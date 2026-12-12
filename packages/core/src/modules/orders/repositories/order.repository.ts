import { Prisma } from '../../../../generated/prisma/client.ts';
import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { decodeCursor, encodeCursor } from '../../../shared/pagination/cursor.ts';
import { toOrderHead } from '../mappers/order-row.mapper.ts';
import type { CurrentOrderStatus } from '../entities/order-status.entity.ts';
import type { Order, OrderItem } from '../entities/order.entity.ts';
import type {
  CanonicalOrderRequest,
  OrderHead,
  OrderListFilter,
  OrderPageQuery,
  OrderPageRequest,
  OrderQuery,
  PositionedOrder,
  RawOrderRow,
} from '../types.ts';
import type { OrderStatus } from '@orders/contracts';
import type { Page } from '../../../shared/pagination/types.ts';
import type { Tx } from '../../../platform/db/types.ts';

const INT4_MIN = -2_147_483_648;
const INT4_MAX = 2_147_483_647;

/** The orders table with its items. Every method runs on the client it is given: `deps.prisma` or the service's `tx`. */
export const orderRepository = {
  async findById(db: Tx, orderId: number): Promise<Order | null> {
    return findOrder(db, Prisma.sql`o.id = ${orderId}`);
  },

  /** Another user's order is not found, exactly like a missing one. */
  async findByIdForUser(db: Tx, orderId: number, userId: number): Promise<Order | null> {
    return findOrder(db, Prisma.sql`o.id = ${orderId} AND o.user_id = ${userId}`);
  },

  /** For an id just read from the database: its absence is a broken invariant, not a NotFound. */
  async getExisting(db: Tx, orderId: number): Promise<Order> {
    const order = await findOrder(db, Prisma.sql`o.id = ${orderId}`);
    if (order === null) {
      throw new Error(`order ${String(orderId)} disappeared while being read`);
    }
    return order;
  },

  async findPage(db: Tx, filter: OrderListFilter, page: OrderPageRequest): Promise<Page<Order>> {
    return readOrderPage(db, { filter: toFilterSql(filter), limit: page.limit, cursor: page.cursor });
  },

  /** The order stored under (userId, idempotencyKey) with the hash of the request that created it. */
  async findByIdempotencyKey(
    db: Tx,
    key: { readonly userId: number; readonly idempotencyKey: string },
  ): Promise<{ id: number; requestHash: string } | null> {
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
        statusHistory: { create: { fromStatus: null, toStatus: 'CREATED' } },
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
  async updateStatusIfUnchanged(
    tx: Tx,
    change: { readonly orderId: number; readonly fromStatus: OrderStatus; readonly toStatus: OrderStatus },
  ): Promise<number> {
    const { count } = await tx.order.updateMany({
      where: { id: change.orderId, status: change.fromStatus },
      data: { status: change.toStatus },
    });
    return count;
  },

  /** SUM(bigint) yields numeric in PostgreSQL, so the outer cast keeps the result a bigint. */
  async getTotalMinor(prisma: PrismaClient, orderId: number): Promise<bigint> {
    assertInt4(orderId);
    const rows = await prisma.$queryRaw<{ total: unknown }[]>`
    SELECT COALESCE(SUM(quantity::bigint * unit_price_minor), 0)::bigint AS total
    FROM order_items
    WHERE order_id = ${orderId}`;
    return toBigintTotal(rows[0]?.total);
  },
};

function toFilterSql(filter: OrderListFilter): Prisma.Sql {
  return 'userId' in filter ? Prisma.sql`o.user_id = ${filter.userId}` : Prisma.sql`o.status = ${filter.status}::order_status`;
}

/**
 * Orders matching `filter`, newest first by (created_at DESC, id DESC), with items and the total summed in SQL
 * as bigint. Accepts a client or a transaction.
 */
async function findOrders(db: Tx, query: OrderQuery): Promise<readonly PositionedOrder[]> {
  const rows = await db.$queryRaw<RawOrderRow[]>`
    SELECT o.id, o.user_id, o.status::text AS status, o.created_at,
      to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS position_created_at,
      (SELECT COALESCE(SUM(i.quantity::bigint * i.unit_price_minor), 0)::bigint
        FROM order_items i WHERE i.order_id = o.id) AS total_minor
    FROM orders o
    WHERE ${query.filter}
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT ${query.limit}`;
  const heads = rows.map(toOrderHead);
  const itemsByOrder = await findItemsByOrder(db, heads.map(({ id }) => id));
  return heads.map((head) => toPositionedOrder(head, itemsByOrder.get(head.id) ?? []));
}

async function findOrder(db: Tx, filter: Prisma.Sql): Promise<Order | null> {
  const [found] = await findOrders(db, { filter, limit: 1 });
  return found?.order ?? null;
}

async function findItemsByOrder(db: Tx, orderIds: readonly number[]): Promise<ReadonlyMap<number, readonly OrderItem[]>> {
  const rows = await db.orderItem.findMany({
    where: { orderId: { in: [...orderIds] } },
    orderBy: [{ orderId: 'asc' }, { productId: 'asc' }],
    select: { orderId: true, productId: true, quantity: true, unitPriceMinor: true },
  });
  const itemsByOrder = new Map<number, OrderItem[]>();
  for (const { orderId, ...item } of rows) {
    itemsByOrder.set(orderId, [...(itemsByOrder.get(orderId) ?? []), item]);
  }
  return itemsByOrder;
}

function toPositionedOrder(head: OrderHead, items: readonly OrderItem[]): PositionedOrder {
  const { positionCreatedAt, ...order } = head;
  return { order: { ...order, items }, position: { createdAt: positionCreatedAt, id: head.id } };
}

/** Keyset page by (created_at DESC, id DESC); one extra row tells whether a next page exists. */
async function readOrderPage(db: Tx, query: OrderPageQuery): Promise<Page<Order>> {
  const after = toKeysetCondition(query.cursor);
  const found = await findOrders(db, { filter: Prisma.sql`(${query.filter}) ${after}`, limit: query.limit + 1 });
  const items = found.slice(0, query.limit).map(({ order }) => order);
  return { items, nextCursor: toNextCursor(found, query.limit) };
}

// Compared in SQL at full microsecond precision; the string goes back to timestamptz unchanged.
function toKeysetCondition(cursor: string | undefined): Prisma.Sql {
  if (cursor === undefined) {
    return Prisma.empty;
  }
  const { createdAt, id } = decodeCursor(cursor);
  return Prisma.sql`AND (o.created_at, o.id) < (${createdAt}::timestamptz, ${id})`;
}

function toNextCursor(found: readonly PositionedOrder[], limit: number): string | null {
  const lastOnPage = found[limit - 1];
  if (found.length <= limit || lastOnPage === undefined) {
    return null;
  }
  return encodeCursor(lastOnPage.position);
}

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
