import { testPrisma } from '@orders/database/testing';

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

export interface OutboxLock {
  readonly release: () => Promise<void>;
}

/** Holds LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE in an open transaction until release() is called. */
export async function holdOutboxLock(): Promise<OutboxLock> {
  const locked = deferred();
  const released = deferred();
  const transaction = testPrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE`;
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
