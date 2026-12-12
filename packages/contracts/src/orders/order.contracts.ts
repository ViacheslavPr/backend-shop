import { z } from 'zod';
import { IsoDateTime, PositiveInt4 } from '../shared/limits.contracts.ts';
import { OrderStatus } from './order-status.contracts.ts';

const MAX_ORDER_ITEMS = 50;
const MAX_ITEM_QUANTITY = 10000;

export const CreateOrderRequest = z.object({
  items: z
    .array(
      z.object({
        productId: PositiveInt4,
        quantity: z.int().min(1).max(MAX_ITEM_QUANTITY),
      }),
    )
    .min(1)
    .max(MAX_ORDER_ITEMS),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

export const OrderItemDto = z.object({
  productId: z.int(),
  quantity: z.int(),
  unitPriceMinor: z.int(),
});
export type OrderItemDto = z.infer<typeof OrderItemDto>;

export const OrderDto = z.object({
  id: z.int(),
  userId: z.int(),
  status: OrderStatus,
  createdAt: IsoDateTime,
  items: z.array(OrderItemDto),
  totalMinor: z.int(),
});
export type OrderDto = z.infer<typeof OrderDto>;

export const OrderStatusHistoryEntryDto = z.object({
  fromStatus: OrderStatus.nullable(),
  toStatus: OrderStatus,
  changedAt: IsoDateTime,
});
export type OrderStatusHistoryEntryDto = z.infer<typeof OrderStatusHistoryEntryDto>;

export const ChangeOrderStatusRequest = z.object({ toStatus: OrderStatus });
export type ChangeOrderStatusRequest = z.infer<typeof ChangeOrderStatusRequest>;
