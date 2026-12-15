import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import { testDatabaseUrl, testPrisma } from '../truncate/index.ts';
import { withClient } from '../with-client/index.ts';
import { deferred } from '../../deferred/index.ts';
import { TEST_STATEMENT_TIMEOUT_MS, TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';
import type { CapturedFailure } from '../../types.ts';
import { rejectionOf } from '../../rejection-of/index.ts';
import { waitUntil } from '../../wait-until/index.ts';

/**
 * What PostgreSQL (lc_messages C or en_*) says with a 57014 it raised because statement_timeout ran out. Production does
 * not read it (every 57014 but the user-cancel text is a timeout); tests pin the live text with it.
 */
export const STATEMENT_TIMEOUT_MESSAGE = 'canceling statement due to statement timeout';
/** Far past the timeout: only the server-side cancel can end the sleep. */
const SLEEP_SECONDS = (TEST_STATEMENT_TIMEOUT_MS * 20) / MS_PER_SECOND;

async function sleepPastTimeoutFailure(): Promise<CapturedFailure> {
  return withClient(
    testDatabaseUrl,
    async (prisma) => {
      // $executeRaw: pg_sleep returns void, a column type the adapter cannot read back.
      const error = await rejectionOf(prisma.$executeRaw`SELECT pg_sleep(${SLEEP_SECONDS})`);
      return { name: 'statement timeout, raw query', error };
    },
    { statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS },
  );
}

/** A model query cannot sleep, so it waits on a table lock held by testPrisma until its statement times out. */
async function lockWaitPastTimeoutFailure(): Promise<CapturedFailure> {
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
    return await withClient(
      testDatabaseUrl,
      async (prisma) => ({
        name: 'statement timeout, model query waiting on a lock',
        error: await rejectionOf(prisma.user.findMany()),
      }),
      { statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS },
    );
  } finally {
    release.resolve();
    await holder;
  }
}

/**
 * Real errors of statements PostgreSQL cancelled at statement_timeout: one that ran too long and one that waited too
 * long for a lock. What an ordinary query meets when the database is overloaded or a row is held too long.
 */
export async function captureStatementTimeoutFailures(): Promise<readonly CapturedFailure[]> {
  return [await sleepPastTimeoutFailure(), await lockWaitPastTimeoutFailure()];
}

/** The backend pid of the one session running `pg_sleep` (other than the caller), once it shows up. */
async function sleepingBackend(): Promise<number> {
  let pid: number | undefined;
  await waitUntil(
    async () => {
      const rows = await testPrisma.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE 'SELECT pg_sleep%'`;
      pid = rows[0]?.pid;
      return pid !== undefined;
    },
    { timeoutMs: TEST_WAIT_MS, what: 'a backend running pg_sleep' },
  );
  return pid ?? 0;
}

/**
 * A real statement another session cancelled with pg_cancel_backend: the same SQLSTATE 57014 as a statement timeout,
 * but a deliberate cancel, not an overloaded database. The cancel comes within a few polls, long before the client's
 * default statement timeout could end the sleep.
 */
export async function captureUserCancelFailure(): Promise<CapturedFailure> {
  return withClient(testDatabaseUrl, async (prisma) => {
    const sleeping = rejectionOf(prisma.$executeRaw`SELECT pg_sleep(${SLEEP_SECONDS})`);
    await testPrisma.$queryRaw`SELECT pg_cancel_backend(${await sleepingBackend()}::int)`;
    return { name: 'statement cancelled on a user request, raw query', error: await sleeping };
  });
}
