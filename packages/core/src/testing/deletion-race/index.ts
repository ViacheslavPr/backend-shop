import { testPrisma } from '../db/truncate/index.ts';
import { lockGateOf, waitForLockWaiters } from '../lock-gate/index.ts';
import { TEST_TX_TIMEOUT_MS } from '../timeouts/index.ts';
import type { Tx } from '../../index.ts';

/**
 * A gate transaction runs `lock` (a `SELECT ... FOR UPDATE` of one row); `contender` starts, and once it is blocked on
 * that row, the gate runs `remove` and commits. A contender blocked in the foreign-key check of an INSERT that
 * references the row (FOR KEY SHARE conflicts with FOR UPDATE) has passed every earlier read, and then finds the row
 * gone. Returns the contender's settlement.
 */
async function raceBehindDeletion<T>(
  steps: { readonly lock: (tx: Tx) => Promise<unknown>; readonly remove: (tx: Tx) => Promise<unknown> },
  contender: () => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  let settled: Promise<PromiseSettledResult<T>[]> = Promise.resolve([]);
  await testPrisma.$transaction(
    async (tx) => {
      await steps.lock(tx);
      const gate = await lockGateOf(tx);
      const started = [contender()];
      settled = Promise.allSettled(started);
      await waitForLockWaiters(gate, 1, started);
      await steps.remove(tx);
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
  return settled;
}

/** {@link raceBehindDeletion} of users row `userId`: the contender's INSERT referencing the user sees it deleted. */
export async function raceBehindUserDeletion<T>(
  userId: number,
  contender: () => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  return raceBehindDeletion(
    {
      lock: async (tx) => tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`,
      remove: async (tx) => tx.$executeRaw`DELETE FROM users WHERE id = ${userId}`,
    },
    contender,
  );
}

/** {@link raceBehindDeletion} of products row `productId`: the contender's INSERT referencing it sees it deleted. */
export async function raceBehindProductDeletion<T>(
  productId: number,
  contender: () => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  return raceBehindDeletion(
    {
      lock: async (tx) => tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`,
      remove: async (tx) => tx.$executeRaw`DELETE FROM products WHERE id = ${productId}`,
    },
    contender,
  );
}
