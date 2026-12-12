import { Prisma } from '../../../../../generated/prisma/client.ts';
import { readOrderPage } from './order-page.ts';
import type { Deps, ListOrdersByStatusInput, Order, Page } from '../../../types.ts';

/** Orders of every user in one status, newest first (back-office view). */
export async function listOrdersByStatus(deps: Deps, input: ListOrdersByStatusInput): Promise<Page<Order>> {
  const filter = Prisma.sql`o.status = ${input.status}::order_status`;
  return readOrderPage(deps.prisma, { filter, limit: input.limit, cursor: input.cursor });
}
