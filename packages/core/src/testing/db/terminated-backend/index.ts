import { setTimeout as sleep } from 'node:timers/promises';
import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import { captureRejection } from '../db-error/index.ts';
import { testDatabaseUrl, testPrisma } from '../truncate/index.ts';
import { withClient } from '../with-client/index.ts';
import { deferred } from '../../deferred/index.ts';
import { TEST_POLL_MS, TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';
import type { CapturedFailure } from '../../types.ts';

/** Outlasts the poll deadline, so the sleep only ever ends by the backend being terminated. */
const SLEEP_SECONDS = TEST_TX_TIMEOUT_MS / MS_PER_SECOND;
/** application_name of each victim client: how the poll finds its backend in pg_stat_activity. */
const SLEEPING_VICTIM = 'orders-test-terminated-sleep';
const LOCK_WAITING_VICTIM = 'orders-test-terminated-lock-wait';

function urlWithApplicationName(applicationName: string): string {
  const url = new URL(testDatabaseUrl);
  url.searchParams.set('application_name', applicationName);
  return url.toString();
}

async function waitingBackendPid(applicationName: string): Promise<number | undefined> {
  const rows = await testPrisma.$queryRaw<{ pid: number }[]>`
    SELECT pid FROM pg_stat_activity
    WHERE application_name = ${applicationName} AND (wait_event = 'PgSleep' OR wait_event_type = 'Lock')`;
  return rows[0]?.pid;
}

function assertBeforeDeadline(deadline: number, applicationName: string): void {
  if (Date.now() <= deadline) {
    return;
  }
  throw new Error(`no waiting backend with application_name ${applicationName}`);
}

/** Waits until the backend of `applicationName` sits in a running statement, then terminates it as an admin would. */
async function terminateOnceWaiting(applicationName: string): Promise<void> {
  const deadline = Date.now() + TEST_WAIT_MS;
  let pid = await waitingBackendPid(applicationName);
  while (pid === undefined) {
    assertBeforeDeadline(deadline, applicationName);
    await sleep(TEST_POLL_MS);
    pid = await waitingBackendPid(applicationName);
  }
  await testPrisma.$queryRaw`SELECT pg_terminate_backend(${pid}::int)`;
}

async function terminatedSleepFailure(): Promise<CapturedFailure> {
  return withClient(urlWithApplicationName(SLEEPING_VICTIM), async (prisma) => {
    const victim = captureRejection(prisma.$queryRaw`SELECT pg_sleep(${SLEEP_SECONDS})`);
    await terminateOnceWaiting(SLEEPING_VICTIM);
    return { name: 'backend terminated, raw query', error: await victim };
  });
}

/** A model query cannot sleep, so it waits on a table lock held by testPrisma until its backend is terminated. */
async function terminatedLockWaitFailure(): Promise<CapturedFailure> {
  const locked = deferred();
  const release = deferred();
  const holder = testPrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE users IN ACCESS EXCLUSIVE MODE`;
      locked.resolve();
      await release.promise;
    },
    { maxWait: TEST_WAIT_MS, timeout: TEST_TX_TIMEOUT_MS },
  );
  try {
    // The holder only settles before `locked` if it failed: racing it surfaces that failure instead of hanging.
    await Promise.race([locked.promise, holder]);
    return await withClient(urlWithApplicationName(LOCK_WAITING_VICTIM), async (prisma) => {
      const victim = captureRejection(prisma.user.findMany());
      await terminateOnceWaiting(LOCK_WAITING_VICTIM);
      return { name: 'backend terminated, model query', error: await victim };
    });
  } finally {
    release.resolve();
    await holder;
  }
}

/**
 * Real errors of queries whose backend an administrator terminated (pg_terminate_backend, SQLSTATE 57P01): what a
 * running query meets when Postgres shuts down or a DBA kills it.
 */
export async function captureTerminatedBackendFailures(): Promise<readonly CapturedFailure[]> {
  return [await terminatedSleepFailure(), await terminatedLockWaitFailure()];
}
