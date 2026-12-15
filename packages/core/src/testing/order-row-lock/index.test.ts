import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, truncateAll } from '../db/truncate/index.ts';
import { waitForLockWaiters } from '../lock-gate/index.ts';
import { settlesWithin } from '../settlements/index.ts';
import { IDEMPOTENCY_KEY, ORDER_CREATED_AT_ISO, insertOrder, orderRows } from '../order-helpers/index.ts';
import { ANNA, insertUser } from '../users/index.ts';
import { TEST_POLL_MS } from '../timeouts/index.ts';
import { raceBehindOrderDeletion, withOrderRowLocked } from './index.ts';

// Both helpers hold `SELECT ... FOR UPDATE` on one orders row: a writer of that row waits behind them, and what
// happens when they let go (commit with nothing written, or delete the row) is what the caller's test observes.

const RELOCKED_HASH = 'written-after-the-lock';

let orderId = 0;

beforeEach(async () => {
  await truncateAll();
  const userId = await insertUser(ANNA.email, ANNA.name);
  orderId = await insertOrder({
    userId,
    idempotencyKey: IDEMPOTENCY_KEY,
    createdAt: new Date(ORDER_CREATED_AT_ISO),
    items: [],
  });
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

function rewriteHash(): Promise<number> {
  return testPrisma.$executeRaw`UPDATE orders SET request_hash = ${RELOCKED_HASH} WHERE id = ${orderId}`;
}

describe('withOrderRowLocked', () => {
  it("holds a writer of the row until the callback resolves, returns the callback's value and writes nothing itself", async () => {
    // Act
    const { writer, whileLocked, hashWhileLocked } = await withOrderRowLocked(orderId, async (gate) => {
      const writing = rewriteHash();
      await waitForLockWaiters(gate, 1, [writing]);
      return {
        writer: writing,
        whileLocked: await settlesWithin(writing, TEST_POLL_MS),
        hashWhileLocked: (await orderRows()).map((row) => row.requestHash),
      };
    });

    // Assert
    expect(whileLocked).toBe('still pending');
    expect(hashWhileLocked).toEqual([`fixture-hash-${IDEMPOTENCY_KEY}`]);
    expect(await writer).toBe(1);
    expect((await orderRows()).map((row) => row.requestHash)).toEqual([RELOCKED_HASH]);
  });
});

describe('raceBehindOrderDeletion', () => {
  it('deletes the row while the contender waits on it, so the contender finds nothing to write', async () => {
    // Act
    const results = await raceBehindOrderDeletion(orderId, rewriteHash);

    // Assert
    expect(results).toEqual([{ status: 'fulfilled', value: 0 }]);
    expect(await orderRows()).toEqual([]);
  });
});
