import { computeOrderRequestHash } from '../../entities/order-request-hash.ts';
import { isUniqueViolation } from '../../../../shared/errors/db-errors.ts';
import { insertOrder } from '../../repositories/insert-order.ts';
import { mergeOrderItems } from './merge-items.ts';
import { findReplayedOrder } from './replay-order.ts';
import type { CanonicalOrderRequest, CreateOrderInput, CreateOrderResult } from '../../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';

/**
 * Creates an order once per (userId, idempotencyKey): the same request again → the stored order with
 * `replayed: true`; a different request under the key → IdempotencyConflictError.
 */
export async function createOrder(deps: Deps, input: CreateOrderInput): Promise<CreateOrderResult> {
  const items = mergeOrderItems(input.items);
  const { userId, idempotencyKey } = input;
  const request = { userId, idempotencyKey, items, requestHash: computeOrderRequestHash(items) };
  try {
    return await deps.prisma.$transaction(async (tx) => createOrReplayInTx(tx, request));
  } catch (error: unknown) {
    return replayAfterLostRace(deps, request, error);
  }
}

async function createOrReplayInTx(tx: Tx, request: CanonicalOrderRequest): Promise<CreateOrderResult> {
  const replayed = await findReplayedOrder(tx, request);
  if (replayed !== null) {
    return { order: replayed, replayed: true };
  }
  return { order: await insertOrder(tx, request), replayed: false };
}

// A concurrent request with the same key committed first: UNIQUE(user_id, idempotency_key) aborted our transaction,
// so the winner's order is read in a fresh query and judged by the same replay rule.
async function replayAfterLostRace(deps: Deps, request: CanonicalOrderRequest, error: unknown): Promise<CreateOrderResult> {
  if (!isUniqueViolation(error)) {
    throw error;
  }
  const replayed = await findReplayedOrder(deps.prisma, request);
  if (replayed === null) {
    throw error;
  }
  return { order: replayed, replayed: true };
}
