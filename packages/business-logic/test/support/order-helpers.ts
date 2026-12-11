import { expect } from 'vitest';
import type { OrderStatus } from '@orders/contracts';
import { testPrisma } from '@orders/database/testing';
import { NotFoundError } from '../../src/index.ts';
import { outboxRows, type OutboxRow, type ProductRow, productRows } from './helpers.ts';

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

export interface OrderRow {
  readonly id: number;
  readonly userId: number;
  readonly status: OrderStatus;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly createdAt: Date;
}

export interface ItemRow {
  readonly orderId: number;
  readonly productId: number;
  readonly quantity: number;
  readonly unitPriceMinor: number;
}

export interface HistoryRow {
  readonly id: number;
  readonly orderId: number;
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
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

export interface DbState {
  readonly orders: OrderRow[];
  readonly items: ItemRow[];
  readonly history: HistoryRow[];
  readonly outbox: OutboxRow[];
  readonly products: ProductRow[];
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

export interface FixtureOrder {
  readonly userId: number;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly status?: OrderStatus;
  readonly items: readonly { readonly productId: number; readonly quantity: number; readonly unitPriceMinor: number }[];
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
