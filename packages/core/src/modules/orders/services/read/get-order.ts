import { Prisma } from '../../../../../generated/prisma/client.ts';
import { NotFoundError } from '../../../../shared/errors/domain-errors.ts';
import { findOrder } from '../../repositories/order-reader.ts';
import type { GetOrderInput, Order } from '../../../types.ts';
import type { Deps } from '../../../../platform/db/types.ts';

/** Another user's order is reported exactly like a missing one, so its existence is not revealed. */
export async function getOrder(deps: Deps, input: GetOrderInput): Promise<Order> {
  const order = await findOrder(deps.prisma, Prisma.sql`o.id = ${input.orderId} AND o.user_id = ${input.userId}`);
  if (order === null) {
    throw new NotFoundError('order');
  }
  return order;
}
