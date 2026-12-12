import type { PrismaClient } from '../../../../generated/prisma/client.ts';

const INT4_MIN = -2_147_483_648;
const INT4_MAX = 2_147_483_647;

/** SUM(bigint) yields numeric in PostgreSQL, so the outer cast keeps the result a bigint. */
export async function getOrderTotalMinor(prisma: PrismaClient, orderId: number): Promise<bigint> {
  assertInt4(orderId);
  const rows = await prisma.$queryRaw<{ total: unknown }[]>`
    SELECT COALESCE(SUM(quantity::bigint * unit_price_minor), 0)::bigint AS total
    FROM order_items
    WHERE order_id = ${orderId}`;
  return toBigintTotal(rows[0]?.total);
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
