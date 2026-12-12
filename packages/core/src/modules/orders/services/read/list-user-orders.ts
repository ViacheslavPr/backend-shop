import { Prisma } from '../../../../../generated/prisma/client.ts';
import { readOrderPage } from './order-page.ts';
import type { Deps, ListUserOrdersInput, Order, Page } from '../../../types.ts';

/** The user's orders, newest first; a cursor is only a position, so a foreign one never leaks other users' orders. */
export async function listUserOrders(deps: Deps, input: ListUserOrdersInput): Promise<Page<Order>> {
  const filter = Prisma.sql`o.user_id = ${input.userId}`;
  return readOrderPage(deps.prisma, { filter, limit: input.limit, cursor: input.cursor });
}
