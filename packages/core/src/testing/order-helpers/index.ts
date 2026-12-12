import { expect } from 'vitest';
import { MAX_ORDER_QUANTITY } from '@orders/contracts';
import { testPrisma } from '../db/truncate/index.ts';
import { NotFoundError } from '../../index.ts';
import { INT4_MAX, outboxRows, productRows, seedProducts } from '../domain-helpers/index.ts';
import type { DbState, FixtureOrder, HistoryRow, ItemRow, OrderKeys, OrderRow, OutboxRow, ProductRow } from '../types.ts';
import type { OrderItem } from '../../modules/orders/index.ts';

/** Users need some password_hash; hashing is auth's concern, not the orders tests'. */
const FIXTURE_PASSWORD_HASH = 'fixture-password-hash';

/** Inserts a user directly (no argon2 work) and returns its id. */
export async function insertUser(email: string, name: string): Promise<number> {
  const created = await testPrisma.user.create({
    data: { email, name, passwordHash: FIXTURE_PASSWORD_HASH },
    select: { id: true },
  });
  return created.id;
}

/** Every orders row (without updated_at), ordered by id. */
export async function orderRows(): Promise<OrderRow[]> {
  return testPrisma.order.findMany({
    orderBy: { id: 'asc' },
    select: { id: true, userId: true, status: true, idempotencyKey: true, requestHash: true, createdAt: true },
  });
}

/** Every order_items row, ordered by (order_id, product_id). */
export async function itemRows(): Promise<ItemRow[]> {
  return testPrisma.orderItem.findMany({ orderBy: [{ orderId: 'asc' }, { productId: 'asc' }] });
}

/** Every order_status_history row, ordered by id. */
export async function historyRows(): Promise<HistoryRow[]> {
  return testPrisma.orderStatusHistory.findMany({ orderBy: { id: 'asc' } });
}

/** Every row createOrder could touch, for before/after comparisons. */
export async function dbState(): Promise<DbState> {
  return {
    orders: await orderRows(),
    items: await itemRows(),
    history: await historyRows(),
    outbox: await outboxRows(),
    products: await productRows(),
  };
}

/**
 * Inserts an order straight into the DB (not through createOrder), so read tests depend only on the readers.
 * Items are inserted in the given order; one history row null → CREATED at createdAt.
 */
export async function insertOrder(order: FixtureOrder): Promise<number> {
  const created = await testPrisma.order.create({
    data: {
      userId: order.userId,
      idempotencyKey: order.idempotencyKey,
      requestHash: `fixture-hash-${order.idempotencyKey}`,
      status: order.status ?? 'CREATED',
      createdAt: order.createdAt,
      statusHistory: { create: [{ fromStatus: null, toStatus: 'CREATED', changedAt: order.createdAt }] },
    },
    select: { id: true },
  });
  for (const item of order.items) {
    await testPrisma.orderItem.create({ data: { orderId: created.id, ...item } });
  }
  return created.id;
}

/** Sets orders.created_at to an exact PostgreSQL timestamptz literal (microsecond precision, unlike JS Date). */
export async function setCreatedAtExactly(orderId: number, timestamptz: string): Promise<void> {
  await testPrisma.$executeRaw`UPDATE orders SET created_at = ${timestamptz}::timestamptz WHERE id = ${orderId}`;
}

/** Asserts `error` is the one NotFoundError('order') every missing or foreign order must produce. */
export function expectOrderNotFound(error: unknown): void {
  expect(error).toBeInstanceOf(NotFoundError);
  expect(error).toMatchObject({ code: 'NOT_FOUND', entity: 'order', message: 'order not found' });
}

let orderKeySequence = 0;

/** orders.idempotency_key / request_hash are NOT NULL; every fixture order gets a fresh key. */
export function newOrderKeys(): OrderKeys {
  orderKeySequence += 1;
  return { idempotencyKey: `fixture-key-${orderKeySequence}`, requestHash: 'fixture-request-hash' };
}

/**
 * Seeds 421 products (ids `firstProductId` .. `firstProductId + 420`) and returns order lines for them whose
 * snapshot total is exactly Number.MAX_SAFE_INTEGER + `extraMinor`, every line within MAX_ORDER_QUANTITY (10000):
 *   419 × 10000 × 2147483647 = 8997956480930000
 *   + 1 × 10000 × 924277381   =    9242773810000
 *   + 1 × 1 × (991 + extra)   →  9007199254740991 + extra  (2^53 − 1 + extra)
 */
export async function seedSafeIntegerBoundaryItems(firstProductId: number, extraMinor: 0 | 1): Promise<OrderItem[]> {
  const productIds = Array.from({ length: 421 }, (_unused, index) => firstProductId + index);
  await seedProducts(productIds.map((id) => ({ id, name: `Bulk ${String(id)}`, priceMinor: INT4_MAX })));
  const fullLines = productIds
    .slice(0, 419)
    .map((productId) => ({ productId, quantity: MAX_ORDER_QUANTITY, unitPriceMinor: INT4_MAX }));
  return [
    ...fullLines,
    { productId: firstProductId + 419, quantity: MAX_ORDER_QUANTITY, unitPriceMinor: 924_277_381 },
    { productId: firstProductId + 420, quantity: 1, unitPriceMinor: 991 + extraMinor },
  ];
}
