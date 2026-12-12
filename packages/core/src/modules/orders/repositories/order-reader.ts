import { Prisma } from '../../../../generated/prisma/client.ts';
import { toOrderHead } from './order-row-mapper.ts';
import type { Order, OrderHead, OrderItem, OrderQuery, PositionedOrder, RawOrderRow } from '../../types.ts';
import type { Tx } from '../../../platform/db/types.ts';

/**
 * Orders matching `filter`, newest first by (created_at DESC, id DESC), with items and the total summed in SQL
 * as bigint. Accepts a client or a transaction.
 */
export async function findOrders(db: Tx, query: OrderQuery): Promise<readonly PositionedOrder[]> {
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

export async function findOrder(db: Tx, filter: Prisma.Sql): Promise<Order | null> {
  const [found] = await findOrders(db, { filter, limit: 1 });
  return found?.order ?? null;
}

/** For an id just read from the database: its absence is a broken invariant, not a NotFound. */
export async function getExistingOrder(db: Tx, orderId: number): Promise<Order> {
  const order = await findOrder(db, Prisma.sql`o.id = ${orderId}`);
  if (order === null) {
    throw new Error(`order ${String(orderId)} disappeared while being read`);
  }
  return order;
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
