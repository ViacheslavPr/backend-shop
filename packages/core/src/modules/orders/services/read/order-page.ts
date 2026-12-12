import { Prisma } from '../../../../../generated/prisma/client.ts';
import { decodeCursor, encodeCursor } from '../../../../shared/pagination/cursor.ts';
import { findOrders } from '../../repositories/order-reader.ts';
import type { Order, OrderPageQuery, PositionedOrder } from '../../../types.ts';
import type { Tx } from '../../../../platform/db/types.ts';
import type { Page } from '../../../../shared/pagination/types.ts';

/** Keyset page by (created_at DESC, id DESC); one extra row tells whether a next page exists. */
export async function readOrderPage(db: Tx, query: OrderPageQuery): Promise<Page<Order>> {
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
