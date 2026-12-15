import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import { testDatabaseUrl, testPrisma } from '../truncate/index.ts';
import { withClient } from '../with-client/index.ts';
import { deferred } from '../../deferred/index.ts';
import { TEST_POLL_MS, TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';
import type { CapturedFailure } from '../../types.ts';
import { rejectionOf } from '../../rejection-of/index.ts';

/** Outlasts the poll deadline, so the sleep only ever ends by the backend being terminated. */
const SLEEP_SECONDS = TEST_TX_TIMEOUT_MS / MS_PER_SECOND;
/** What Postgres tells a backend that pg_terminate_backend ended. */
export const TERMINATED_BY_ADMIN = 'terminating connection due to administrator command';

/**
 * application_name of each victim client: how the poll finds its backend in pg_stat_activity. The per-run suffix keeps
 * a concurrent run (another worker or worktree on the same server) from matching, and terminating, our victim's twin.
 * Postgres truncates the name to 63 bytes, so prefix plus UUID must stay within that or the poll never matches.
 */
const RUN_ID = randomUUID();
const SLEEPING_VICTIM = `orders-test-sleep-${RUN_ID}`;
const LOCK_WAITING_VICTIM = `orders-test-lock-wait-${RUN_ID}`;

function urlWithApplicationName(applicationName: string): string {
  const url = new URL(testDatabaseUrl);
  url.searchParams.set('application_name', applicationName);
  return url.toString();
}

async function waitingBackendPid(applicationName: string): Promise<number | undefined> {
  const rows = await testPrisma.$queryRaw<{ pid: number }[]>`
    SELECT pid FROM pg_stat_activity
    WHERE application_name = ${applicationName} AND (wait_event = 'PgSleep' OR wait_event_type = 'Lock')
      AND datname = current_database() AND pid <> pg_backend_pid()`;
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

/**
 * Runs `operation` on the victim's backend, terminates that backend and returns what the operation rejected with. When
 * the termination fails, `release` lets the operation end (frees the lock it waits on) and the victim is settled before
 * the termination error propagates: nothing rejects unobserved, and the victim client disconnects without waiting.
 */
async function terminatedRejection(
  applicationName: string,
  operation: Promise<unknown>,
  release?: () => void,
): Promise<unknown> {
  const victim = rejectionOf(operation);
  try {
    await terminateOnceWaiting(applicationName);
  } catch (error: unknown) {
    release?.();
    await Promise.allSettled([victim]);
    throw error;
  }
  return victim;
}

async function terminatedSleepFailure(): Promise<CapturedFailure> {
  return withClient(urlWithApplicationName(SLEEPING_VICTIM), async (prisma) => {
    const error = await terminatedRejection(SLEEPING_VICTIM, prisma.$queryRaw`SELECT pg_sleep(${SLEEP_SECONDS})`);
    return { name: 'backend terminated, raw query', error };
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
      const error = await terminatedRejection(LOCK_WAITING_VICTIM, prisma.user.findMany(), release.resolve);
      return { name: 'backend terminated, model query', error };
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
