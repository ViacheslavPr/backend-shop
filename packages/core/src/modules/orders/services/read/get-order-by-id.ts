import { Prisma } from '../../../../../generated/prisma/client.ts';
import { NotFoundError } from '../../../../shared/errors/domain-errors.ts';
import { findOrder } from '../../repositories/order-reader.ts';
import type { Deps, GetOrderByIdInput, Order } from '../../../types.ts';

/** Back-office read: the order of any user. */
export async function getOrderById(deps: Deps, input: GetOrderByIdInput): Promise<Order> {
  const order = await findOrder(deps.prisma, Prisma.sql`o.id = ${input.orderId}`);
  if (order === null) {
    throw new NotFoundError('order');
  }
  return order;
}
