import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, truncateAll } from '../db/truncate/index.ts';
import { seedProducts } from '../domain-helpers/index.ts';
import { settlesWithin } from '../settlements/index.ts';
import { lockGateOf, lockWaitersBehind, waitForLockWaiters } from './index.ts';
import type { LockGate } from '../types.ts';
import { TEST_POLL_MS, TEST_TX_TIMEOUT_MS } from '../timeouts/index.ts';

// waitForLockWaiters decides when a race's gate opens: it must count only backends blocked behind that gate
// (not lock waits elsewhere in the database) and must not wait out its timeout for a contender that has
// already settled and so can never block. Not tested: the TEST_WAIT_MS timeout and its pg_stat_activity snapshot
// (a test would have to sit out the timeout).

const GATE_KEY = 8_101_001;
const FOREIGN_KEY = 8_101_002;
const PRODUCT = { id: 1, name: 'Keyboard', priceMinor: 4_990 } as const;

/** Well under the TEST_WAIT_MS timeout: a helper that ignores a settled contender cannot finish this fast. */
const FAIL_FAST_WITHIN_MS = 2_000;
/** Polls of the helper to sit through: a helper that counts the foreign waiter resolves well within them. */
const POLLS_NOT_RESOLVED = 25;
const NOT_RESOLVED_FOR_MS = POLLS_NOT_RESOLVED * TEST_POLL_MS;

/** Runs `body` inside a transaction holding advisory lock `key`; the lock is released when `body` resolves. */
async function holdingAdvisoryLock<T>(key: number, body: (gate: LockGate) => Promise<T>): Promise<T> {
  return testPrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key})`;
      return body(await lockGateOf(tx));
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
}

/** A transaction that waits for advisory lock `key`, then commits; resolves once it got the lock. */
async function waitForAdvisoryLock(key: number): Promise<void> {
  await testPrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key})`;
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
}

/** Runs `body` inside a transaction holding `SELECT ... FOR UPDATE` on products row `productId`. */
async function holdingProductRowLock<T>(productId: number, body: (gate: LockGate) => Promise<T>): Promise<T> {
  return testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`;
      return body(await lockGateOf(tx));
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
}

/** A transaction that waits for `SELECT ... FOR UPDATE` on products row `productId`, then commits. */
async function waitForProductRowLock(productId: number): Promise<void> {
  await testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`;
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
}

/** Backends whose blockers include the gate itself (what a non-recursive count would see). */
async function directWaitersOf(gate: LockGate): Promise<number> {
  const rows = await testPrisma.$queryRaw<{ waiting: number }[]>`
    SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${gate.pid}::int = ANY (pg_blocking_pids(pid))`;
  return rows[0]?.waiting ?? 0;
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('waitForLockWaiters', () => {
  it('resolves once a contender is blocked behind the gate', async () => {
    // Arrange + Act
    const outcome = await holdingAdvisoryLock(GATE_KEY, async (gate) => {
      const contender = waitForAdvisoryLock(GATE_KEY);
      const waited = await settlesWithin(waitForLockWaiters(gate, 1, [contender]), FAIL_FAST_WITHIN_MS);
      return { waited, contender: Promise.allSettled([contender]) };
    });

    // Assert
    expect(outcome.waited).toBe('settled');
    expect(await outcome.contender).toEqual([{ status: 'fulfilled', value: undefined }]);
  });

  it('does not count a backend blocked on a lock the gate does not hold', async () => {
    // Arrange: a foreign holder keeps a second backend waiting on its lock for the whole test
    const { early, later, waited, foreign } = await holdingAdvisoryLock(FOREIGN_KEY, async () => {
      const foreignWaiter = waitForAdvisoryLock(FOREIGN_KEY);
      const behindGate = await holdingAdvisoryLock(GATE_KEY, async (gate) => {
        // Act: nothing waits behind the gate yet; then one contender queues behind it
        const waiting = waitForLockWaiters(gate, 1, [new Promise<never>(() => undefined)]);
        const stillWaiting = await settlesWithin(waiting, NOT_RESOLVED_FOR_MS);
        const contender = waitForAdvisoryLock(GATE_KEY);
        const afterContender = await settlesWithin(waiting, FAIL_FAST_WITHIN_MS);
        return {
          early: stillWaiting,
          later: afterContender,
          waited: await Promise.allSettled([waiting]),
          contender: Promise.allSettled([contender]),
        };
      });
      await behindGate.contender;
      return { ...behindGate, foreign: Promise.allSettled([foreignWaiter]) };
    });

    // Assert
    expect(early).toBe('still pending');
    expect(later).toBe('settled');
    expect(waited).toEqual([{ status: 'fulfilled', value: undefined }]);
    expect(await foreign).toEqual([{ status: 'fulfilled', value: undefined }]);
  });

  it('rejects at once, with the reason, when a contender settles before it is blocked', async () => {
    // Arrange
    const reason = new Error('contender failed before reaching the lock');

    // Act
    const { outcome, waited } = await holdingAdvisoryLock(GATE_KEY, async (gate) => {
      const waiting = waitForLockWaiters(gate, 1, [Promise.reject(reason)]);
      return {
        outcome: await settlesWithin(waiting, FAIL_FAST_WITHIN_MS),
        waited: await Promise.allSettled([waiting]),
      };
    });

    // Assert
    expect(outcome).toBe('settled');
    expect(waited).toEqual([{ status: 'rejected', reason: expect.any(Error) }]);
    expect(waited[0]).toMatchObject({
      reason: {
        message: '1 of 1 contenders settled before 1 were blocked behind the gate',
        cause: [{ status: 'rejected', reason }],
      },
    });
  });

  it('counts a contender queued behind another contender for the same row lock', async () => {
    // Arrange
    await seedProducts([PRODUCT]);

    // Act: the second contender waits on the first one's tuple lock, not on the gate, so only one backend has the
    // gate among its blockers (`direct`): a count of direct waiters alone would never reach 2
    const outcome = await holdingProductRowLock(PRODUCT.id, async (gate) => {
      const contenders = [waitForProductRowLock(PRODUCT.id), waitForProductRowLock(PRODUCT.id)];
      const waited = await settlesWithin(waitForLockWaiters(gate, 2, contenders), FAIL_FAST_WITHIN_MS);
      return { waited, direct: await directWaitersOf(gate), contenders: Promise.allSettled(contenders) };
    });

    // Assert
    expect(outcome.waited).toBe('settled');
    expect(outcome.direct).toBe(1);
    expect(await outcome.contenders).toEqual([
      { status: 'fulfilled', value: undefined },
      { status: 'fulfilled', value: undefined },
    ]);
  });
});

describe('lockWaitersBehind', () => {
  it('counts 0 before a contender queues behind the gate and 1 once it does, ignoring a foreign waiter', async () => {
    // Arrange: a foreign holder keeps a second backend waiting on its lock for the whole test
    const counts = await holdingAdvisoryLock(FOREIGN_KEY, async (foreignGate) => {
      const foreignWaiter = waitForAdvisoryLock(FOREIGN_KEY);
      await waitForLockWaiters(foreignGate, 1, [foreignWaiter]);
      const inside = await holdingAdvisoryLock(GATE_KEY, async (gate) => {
        // Act
        const before = await lockWaitersBehind(gate);
        const contender = waitForAdvisoryLock(GATE_KEY);
        await waitForLockWaiters(gate, 1, [contender]);
        const after = await lockWaitersBehind(gate);
        return { before, after, contender: Promise.allSettled([contender]) };
      });
      await inside.contender;
      return { before: inside.before, after: inside.after, foreign: Promise.allSettled([foreignWaiter]) };
    });

    // Assert
    expect({ before: counts.before, after: counts.after }).toEqual({ before: 0, after: 1 });
    expect(await counts.foreign).toEqual([{ status: 'fulfilled', value: undefined }]);
  });
});
