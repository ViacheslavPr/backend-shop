import { INT4_MAX } from '@orders/contracts';
import { INITIAL_ORDER_STATUS } from '../../entities/order-status/index.ts';
import type { OrderItem } from '../../entities/order/index.ts';
import type { CanonicalOrderRequest, CurrentOrderStatus, OrderStatusChange } from '../../types.ts';
import type { Tx } from '../../../../platform/db/types.ts';

const INT4_MIN = -INT4_MAX - 1;

/** Writes and small lookups on the orders table. Reads of whole orders live in repositories/order-read/. */
export const orderRepository = {
  /** The order stored under (userId, idempotencyKey) with the hash of the request that created it. */
  async findByIdempotencyKey(
    db: Tx,
    key: { readonly userId: number; readonly idempotencyKey: string },
  ): Promise<{ readonly id: number; readonly requestHash: string } | null> {
    const { userId, idempotencyKey } = key;
    return db.order.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      select: { id: true, requestHash: true },
    });
  },

  async exists(db: Tx, orderId: number): Promise<boolean> {
    const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true } });
    return order !== null;
  },

  async existsForUser(db: Tx, orderId: number, userId: number): Promise<boolean> {
    const order = await db.order.findFirst({ where: { id: orderId, userId }, select: { id: true } });
    return order !== null;
  },

  // orders may not import auth (no orders -> auth edge), so the existence check reads users here.
  async userExists(db: Tx, userId: number): Promise<boolean> {
    const user = await db.user.findUnique({ where: { id: userId }, select: { id: true } });
    return user !== null;
  },

  /** Order, its priced items and the first history entry null → CREATED, in one INSERT; returns the new id. */
  async create(tx: Tx, request: CanonicalOrderRequest, items: readonly OrderItem[]): Promise<number> {
    const { id } = await tx.order.create({
      data: {
        userId: request.userId,
        idempotencyKey: request.idempotencyKey,
        requestHash: request.requestHash,
        items: { create: [...items] },
        statusHistory: { create: { fromStatus: null, toStatus: INITIAL_ORDER_STATUS } },
      },
      select: { id: true },
    });
    return id;
  },

  // A plain (non-locking) read: a forbidden transition is rejected without waiting on a row lock held by a writer.
  async findCurrentStatus(tx: Tx, orderId: number): Promise<CurrentOrderStatus | null> {
    return tx.order.findUnique({ where: { id: orderId }, select: { userId: true, status: true } });
  },

  // Optimistic check: the UPDATE matches only while the status is still the one read, so of two concurrent
  // identical changes exactly one applies. updateMany also sets @updatedAt. Returns the number of rows changed.
  async updateStatusIfUnchanged(tx: Tx, change: OrderStatusChange): Promise<number> {
    const { count } = await tx.order.updateMany({
      where: { id: change.orderId, status: change.fromStatus },
      data: { status: change.toStatus },
    });
    return count;
  },

  /** SUM(bigint) yields numeric in PostgreSQL, so the outer cast keeps the result a bigint. */
  async getTotalMinor(db: Tx, orderId: number): Promise<bigint> {
    assertInt4(orderId);
    const rows = await db.$queryRaw<{ total: unknown }[]>`
    SELECT COALESCE(SUM(quantity::bigint * unit_price_minor), 0)::bigint AS total
    FROM order_items
    WHERE order_id = ${orderId}`;
    return toBigintTotal(rows[0]?.total);
  },
};

/** order_id is int4: reject anything PostgreSQL would not accept before touching the database. */
function assertInt4(orderId: number): void {
  if (Number.isInteger(orderId) && orderId >= INT4_MIN && orderId <= INT4_MAX) {
    return;
  }
  throw new RangeError(`orderId must be an integer in int4 range, got ${String(orderId)}`);
}

function toBigintTotal(total: unknown): bigint {
  if (typeof total === 'bigint') {
    return total;
  }
  throw new Error(`order total query returned ${typeof total}, expected bigint`);
}
