import { testPrisma } from '../db/truncate/index.ts';
import type { LockGate } from '../types.ts';
import { lockGateOf, waitForLockWaiters } from '../lock-gate/index.ts';
import { TEST_TX_TIMEOUT_MS } from '../timeouts/index.ts';

/**
 * Runs `whileLocked` inside a transaction holding `SELECT ... FOR UPDATE` on orders row `orderId`; the lock is
 * released (commit, nothing written) once `whileLocked` resolves. Lets a test act while a writer is blocked;
 * `whileLocked` gets the gate to wait for that writer with {@link waitForLockWaiters}.
 */
export async function withOrderRowLocked<T>(orderId: number, whileLocked: (gate: LockGate) => Promise<T>): Promise<T> {
  return testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      return whileLocked(await lockGateOf(tx));
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
}

/**
 * A gate transaction holds `SELECT ... FOR UPDATE` on orders row `orderId`; `contender` starts, and once it is
 * blocked on that row (so it has already read the order), the gate DELETEs the order — its items and history
 * cascade — and commits. The contender then finds the row gone. Returns the contender's settlement.
 */
export async function raceBehindOrderDeletion<T>(
  orderId: number,
  contender: () => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  let settled: Promise<PromiseSettledResult<T>[]> = Promise.resolve([]);
  await testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      const gate = await lockGateOf(tx);
      const started = [contender()];
      settled = Promise.allSettled(started);
      await waitForLockWaiters(gate, 1, started);
      await tx.$executeRaw`DELETE FROM orders WHERE id = ${orderId}`;
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
  return settled;
}
