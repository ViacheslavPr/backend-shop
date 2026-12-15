import { EVENT_TYPE } from '@orders/contracts';
import { isForeignKeyViolationOf, isUniqueViolation } from '../../../../platform/db/db-errors/index.ts';
import {
  IdempotencyConflictError,
  NotFoundError,
  UnknownProductsError,
} from '../../../../shared/errors/domain-errors/index.ts';
import { findProductPrices } from '../../../catalog/index.ts';
import { outboxRepository } from '../../../outbox/index.ts';
import { computeOrderRequestHash } from '../../entities/order-request-hash/index.ts';
import { mergeOrderItems } from '../../entities/order/index.ts';
import { orderReadRepository } from '../../repositories/order-read/index.ts';
import { orderRepository } from '../../repositories/order/index.ts';
import type { Order, OrderItem, OrderItemRequest } from '../../entities/order/index.ts';
import type {
  CanonicalOrderRequest,
  CreateOrderInput,
  CreateOrderResult,
  GetOrderByIdInput,
  GetOrderInput,
  ListOrdersByStatusInput,
  ListUserOrdersInput,
} from '../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';
import { timedOperation } from '../../../../platform/logger/timed-operation/index.ts';
import type { LogDeps } from '../../../../platform/logger/types.ts';
import type { Page } from '../../../../shared/pagination/types.ts';

/**
 * Creates an order once per (userId, idempotencyKey): the same request again → the stored order with
 * `replayed: true`; a different request under the key → IdempotencyConflictError.
 */
export async function createOrder(deps: Deps & LogDeps, input: CreateOrderInput): Promise<CreateOrderResult> {
  return timedOperation(deps.logger, { operation: 'order.create', userId: input.userId }, async () =>
    createOrderInTransaction(deps, input),
  );
}

async function createOrderInTransaction(deps: Deps, input: CreateOrderInput): Promise<CreateOrderResult> {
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
async function replayAfterLostRace(
  deps: Deps,
  request: CanonicalOrderRequest,
  error: unknown,
): Promise<CreateOrderResult> {
  if (!isUniqueViolation(error)) {
    throw error;
  }
  const replayed = await findReplayedOrder(deps.prisma, request);
  if (replayed === null) {
    throw error;
  }
  return { order: replayed, replayed: true };
}

/**
 * The order already stored under (userId, idempotencyKey), re-read as it is now, or null if the key is unused.
 * A different request under the same key → IdempotencyConflictError.
 */
async function findReplayedOrder(db: Tx, request: CanonicalOrderRequest): Promise<Order | null> {
  const stored = await orderRepository.findByIdempotencyKey(db, request);
  if (stored === null) {
    return null;
  }
  if (stored.requestHash !== request.requestHash) {
    throw new IdempotencyConflictError();
  }
  return orderReadRepository.getExisting(db, stored.id);
}

/** The foreign key from orders to users, as PostgreSQL names it (migration 20261209130629_init). */
const ORDER_USER_FOREIGN_KEY = 'orders_user_id_fkey';

/** Inside the caller's transaction: order, items at current prices, history null → CREATED and order.created. */
async function insertOrder(tx: Tx, request: CanonicalOrderRequest): Promise<Order> {
  if (!(await orderRepository.userExists(tx, request.userId))) {
    throw new NotFoundError('user');
  }
  const items = await priceItems(tx, request.items);
  const id = await createOrderRow(tx, request, items);
  const order = await orderReadRepository.getExisting(tx, id);
  const { userId, totalMinor } = order;
  await outboxRepository.append(tx, EVENT_TYPE.orderCreated, {
    orderId: id,
    userId,
    totalMinor,
    items: [...order.items],
  });
  return order;
}

// The existence check is a plain read, so the user may be deleted and committed before the INSERT's foreign-key check:
// that check then reports the user missing, which is the same answer as the existence check, not a 500.
async function createOrderRow(tx: Tx, request: CanonicalOrderRequest, items: readonly OrderItem[]): Promise<number> {
  try {
    return await orderRepository.create(tx, request, items);
  } catch (error: unknown) {
    throw isForeignKeyViolationOf(error, ORDER_USER_FOREIGN_KEY) ? new NotFoundError('user') : error;
  }
}

/** Snapshots each product's current price; every missing product id is reported at once (input order: ascending). */
async function priceItems(tx: Tx, items: readonly OrderItemRequest[]): Promise<readonly OrderItem[]> {
  const prices = await findProductPrices(
    tx,
    items.map(({ productId }) => productId),
  );
  const missingIds = items.map(({ productId }) => productId).filter((productId) => !prices.has(productId));
  if (missingIds.length > 0) {
    throw new UnknownProductsError(missingIds);
  }
  return items.flatMap((item) => withPrice(item, prices.get(item.productId)));
}

function withPrice(item: OrderItemRequest, unitPriceMinor: number | undefined): readonly OrderItem[] {
  return unitPriceMinor === undefined ? [] : [{ ...item, unitPriceMinor }];
}

/** Another user's order is reported exactly like a missing one, so its existence is not revealed. */
export async function getOrder(deps: Deps, input: GetOrderInput): Promise<Order> {
  const order = await orderReadRepository.findByIdForUser(deps.prisma, input.orderId, input.userId);
  if (order === null) {
    throw new NotFoundError('order');
  }
  return order;
}

/** Back-office read: the order of any user. */
export async function getOrderById(deps: Deps, input: GetOrderByIdInput): Promise<Order> {
  const order = await orderReadRepository.findById(deps.prisma, input.orderId);
  if (order === null) {
    throw new NotFoundError('order');
  }
  return order;
}

/** The user's orders, newest first; a cursor is only a position, so a foreign one never leaks other users' orders. */
export async function listUserOrders(deps: Deps, input: ListUserOrdersInput): Promise<Page<Order>> {
  return orderReadRepository.findPage(
    deps.prisma,
    { userId: input.userId },
    { limit: input.limit, cursor: input.cursor },
  );
}

/** Orders of every user in one status, newest first (back-office view). */
export async function listOrdersByStatus(deps: Deps, input: ListOrdersByStatusInput): Promise<Page<Order>> {
  return orderReadRepository.findPage(
    deps.prisma,
    { status: input.status },
    { limit: input.limit, cursor: input.cursor },
  );
}
