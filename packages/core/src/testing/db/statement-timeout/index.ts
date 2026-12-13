import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import { testDatabaseUrl, testPrisma } from '../truncate/index.ts';
import { withClient } from '../with-client/index.ts';
import { deferred } from '../../deferred/index.ts';
import { TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';
import type { CapturedFailure } from '../../types.ts';
import { rejectionOf } from '../../rejection-of/index.ts';

/** What Postgres tells a statement it cancelled because it ran past statement_timeout (SQLSTATE 57014). */
export const STATEMENT_TIMEOUT_MESSAGE = 'canceling statement due to statement timeout';
/** The victim client's statement timeout: short, so the capture costs a fraction of a second. */
const VICTIM_STATEMENT_TIMEOUT_MS = 100;
/** Far past the timeout: only the server-side cancel can end the sleep. */
const SLEEP_SECONDS = (VICTIM_STATEMENT_TIMEOUT_MS * 20) / MS_PER_SECOND;

async function sleepPastTimeoutFailure(): Promise<CapturedFailure> {
  return withClient(
    testDatabaseUrl,
    async (prisma) => {
      // $executeRaw: pg_sleep returns void, a column type the adapter cannot read back.
      const error = await rejectionOf(prisma.$executeRaw`SELECT pg_sleep(${SLEEP_SECONDS})`);
      return { name: 'statement timeout, raw query', error };
    },
    { statementTimeoutMs: VICTIM_STATEMENT_TIMEOUT_MS },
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
      async (prisma) => ({ name: 'statement timeout, model query waiting on a lock', error: await rejectionOf(prisma.user.findMany()) }),
      { statementTimeoutMs: VICTIM_STATEMENT_TIMEOUT_MS },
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
