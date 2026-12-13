import { testPrisma } from '../db/truncate/index.ts';
import { TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../timeouts/index.ts';

/**
 * Holds `SELECT … FOR UPDATE` on products row `productId` in a testPrisma transaction while `whileLocked` runs, then
 * commits. A price change (FOR NO KEY UPDATE) and an order item's FK check (FOR KEY SHARE) of that product wait behind it.
 */
export async function withProductRowLocked<T>(productId: number, whileLocked: () => Promise<T>): Promise<T> {
  return testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`;
      return whileLocked();
    },
    { maxWait: TEST_WAIT_MS, timeout: TEST_TX_TIMEOUT_MS },
  );
}
