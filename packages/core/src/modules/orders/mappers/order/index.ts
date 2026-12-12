import type { Order } from '../../entities/order/index.ts';
import type { OrderDto } from '@orders/contracts';

// Items arrive sorted by productId from business-logic, so the order is kept as is.
export function toOrderDto(order: Order): OrderDto {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    items: order.items.map(({ productId, quantity, unitPriceMinor }) => ({ productId, quantity, unitPriceMinor })),
    totalMinor: order.totalMinor,
  };
}
