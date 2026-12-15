import { OrderStatus } from '@orders/contracts';
import { Prisma } from '../../../../../generated/prisma/client.ts';
import { decodeCursor, encodeCursor } from '../../../../shared/pagination/cursor/index.ts';
import type { Order, OrderItem } from '../../entities/order/index.ts';
import type {
  OrderHead,
  OrderListFilter,
  OrderPageQuery,
  OrderPageRequest,
  OrderQuery,
  PositionedOrder,
  RawOrderRow,
} from '../../types.ts';
import type { Page } from '../../../../shared/pagination/types.ts';
import type { Tx } from '../../../../platform/db/types.ts';

/** Reads orders with their items and SQL-summed totals. Every method runs on the client it is given. */
export const orderReadRepository = {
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
};

function toFilterSql(filter: OrderListFilter): Prisma.Sql {
  return 'userId' in filter
    ? Prisma.sql`o.user_id = ${filter.userId}`
    : Prisma.sql`o.status = ${filter.status}::order_status`;
}

// position_created_at is the cursor's createdAt: its to_char format is the SQL side of UTC_MICROSECONDS_FORMAT in
// shared/pagination/cursor; the two are kept in step by the read tests that page through equal timestamps.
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
  const itemsByOrder = await findItemsByOrder(
    db,
    heads.map(({ id }) => id),
  );
  return heads.map((head) => toPositionedOrder(head, itemsByOrder.get(head.id) ?? []));
}

async function findOrder(db: Tx, filter: Prisma.Sql): Promise<Order | null> {
  const [found] = await findOrders(db, { filter, limit: 1 });
  return found?.order ?? null;
}

async function findItemsByOrder(
  db: Tx,
  orderIds: readonly number[],
): Promise<ReadonlyMap<number, readonly OrderItem[]>> {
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

// Raw rows are narrowed column by column: $queryRaw types nothing.
function toOrderHead(row: RawOrderRow): OrderHead {
  return {
    id: narrow(row.id, isNumber, 'id'),
    userId: narrow(row.user_id, isNumber, 'user_id'),
    status: toOrderStatus(row.status),
    createdAt: narrow(row.created_at, isDate, 'created_at'),
    positionCreatedAt: narrow(row.position_created_at, isString, 'position_created_at'),
    totalMinor: toSafeTotalMinor(narrow(row.total_minor, isBigint, 'total_minor')),
  };
}

/** A total beyond 2^53 − 1 would silently lose precision as a number, so it is a hard error instead. */
function toSafeTotalMinor(total: bigint): number {
  const totalMinor = Number(total);
  if (!Number.isSafeInteger(totalMinor)) {
    throw new RangeError(`totalMinor ${total.toString()} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return totalMinor;
}

function toOrderStatus(value: unknown): OrderStatus {
  const parsed = OrderStatus.safeParse(value);
  if (!parsed.success) {
    throw unexpectedColumn('status', value);
  }
  return parsed.data;
}

function narrow<T>(value: unknown, isType: (candidate: unknown) => candidate is T, column: string): T {
  if (!isType(value)) {
    throw unexpectedColumn(column, value);
  }
  return value;
}

function unexpectedColumn(column: string, value: unknown): Error {
  return new Error(`orders query returned an unexpected ${column}: ${typeof value}`);
}

function isNumber(candidate: unknown): candidate is number {
  return typeof candidate === 'number';
}

function isString(candidate: unknown): candidate is string {
  return typeof candidate === 'string';
}

function isBigint(candidate: unknown): candidate is bigint {
  return typeof candidate === 'bigint';
}

function isDate(candidate: unknown): candidate is Date {
  return candidate instanceof Date;
}
