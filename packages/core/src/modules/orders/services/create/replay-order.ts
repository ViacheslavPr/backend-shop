import { IdempotencyConflictError } from '../../../../shared/errors/domain-errors.ts';
import { getExistingOrder } from '../../repositories/order-reader.ts';
import type { CanonicalOrderRequest, Order } from '../../../types.ts';
import type { Tx } from '../../../../platform/db/types.ts';

/**
 * The order already stored under (userId, idempotencyKey), re-read as it is now, or null if the key is unused.
 * A different request under the same key → IdempotencyConflictError.
 */
export async function findReplayedOrder(db: Tx, request: CanonicalOrderRequest): Promise<Order | null> {
  const { userId, idempotencyKey } = request;
  const stored = await db.order.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    select: { id: true, requestHash: true },
  });
  if (stored === null) {
    return null;
  }
  if (stored.requestHash !== request.requestHash) {
    throw new IdempotencyConflictError();
  }
  return getExistingOrder(db, stored.id);
}
