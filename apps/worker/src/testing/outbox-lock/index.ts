import {
  TEST_LOCK_HOLD_LIMIT_MS,
  deferred,
  lockGateOf,
  lockWaitersBehind,
  testPrisma,
  waitForLockWaiters,
} from '@orders/core/testing';
import type { LockGate } from '@orders/core/testing';
import type { Tx } from '@orders/core';
import type { OutboxLock } from '../types.ts';

// ACCESS EXCLUSIVE blocks every query on the table. SHARE blocks writes (UPDATE, DELETE) but not SELECT ... FOR UPDATE,
// so the claim still runs while a DELETE waits.
const LOCK_STATEMENTS = {
  'ACCESS EXCLUSIVE': (tx: Tx) => tx.$executeRaw`LOCK TABLE outbox_events IN ACCESS EXCLUSIVE MODE`,
  SHARE: (tx: Tx) => tx.$executeRaw`LOCK TABLE outbox_events IN SHARE MODE`,
} as const;

/**
 * Stands in for a contender whose promise the test cannot see (the loop runs its claim in the background): it never
 * settles, so the wait ends only once a query is blocked, or at TEST_WAIT_MS with a pg_stat_activity snapshot.
 */
const UNSEEN_CONTENDER = new Promise<never>(() => undefined);

/** Holds LOCK TABLE outbox_events IN <mode> MODE in an open transaction until release() is called. */
export async function holdOutboxLock(mode: keyof typeof LOCK_STATEMENTS = 'ACCESS EXCLUSIVE'): Promise<OutboxLock> {
  const locked = deferred<LockGate>();
  const released = deferred();
  const transaction = testPrisma.$transaction(
    async (tx) => {
      await LOCK_STATEMENTS[mode](tx);
      locked.resolve(await lockGateOf(tx));
      await released.promise;
    },
    { timeout: TEST_LOCK_HOLD_LIMIT_MS },
  );
  await Promise.race([locked.promise, transaction]);
  return {
    gate: await locked.promise,
    release: async () => {
      released.resolve();
      await transaction;
    },
  };
}

/**
 * Resolves once a query is blocked behind `lock`. `contender` is the operation expected to block, when the test has
 * its promise (a worker process's exit): if it settles first, the wait fails at once instead of timing out.
 */
export async function waitForBlockedOutboxQuery(
  lock: OutboxLock,
  contender: Promise<unknown> = UNSEEN_CONTENDER,
): Promise<void> {
  await waitForLockWaiters(lock.gate, 1, [contender]);
}

/** Number of backends currently blocked behind `lock` (and only behind it). */
export async function blockedOutboxQueries(lock: OutboxLock): Promise<number> {
  return lockWaitersBehind(lock.gate);
}
