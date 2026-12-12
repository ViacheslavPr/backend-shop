import { testPrisma } from '@orders/core/testing';
import type { Tx } from '../../types.ts';

const LOCK_HOLD_LIMIT_MS = 60_000;

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// ACCESS EXCLUSIVE blocks every query on the table. SHARE blocks writes (UPDATE, DELETE) but not SELECT ... FOR UPDATE,
// so the claim still runs while a DELETE waits.
const LOCK_STATEMENTS = {
  'ACCESS EXCLUSIVE': (tx: Tx) => tx.$executeRaw`LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE`,
  SHARE: (tx: Tx) => tx.$executeRaw`LOCK TABLE outbox_events IN SHARE MODE`,
} as const;

export interface OutboxLock {
  readonly release: () => Promise<void>;
}

/** Holds LOCK TABLE outbox_events IN <mode> MODE in an open transaction until release() is called. */
export async function holdOutboxLock(mode: keyof typeof LOCK_STATEMENTS = 'ACCESS EXCLUSIVE'): Promise<OutboxLock> {
  const locked = deferred();
  const released = deferred();
  const transaction = testPrisma.$transaction(
    async (tx) => {
      await LOCK_STATEMENTS[mode](tx);
      locked.resolve();
      await released.promise;
    },
    { timeout: LOCK_HOLD_LIMIT_MS },
  );
  await Promise.race([locked.promise, transaction]);
  return {
    release: async () => {
      released.resolve();
      await transaction;
    },
  };
}

interface WaitingCount {
  readonly waiting: bigint;
}

/** Number of other backends currently blocked on a lock while running a query on outbox_events. */
export async function blockedOutboxQueries(): Promise<number> {
  const rows = await testPrisma.$queryRaw<WaitingCount[]>`
    SELECT count(*) AS waiting FROM pg_stat_activity
    WHERE datname = current_database()
      AND pid <> pg_backend_pid()
      AND wait_event_type = 'Lock'
      AND query ILIKE '%outbox_events%'`;
  return Number(rows[0]?.waiting ?? 0);
}
