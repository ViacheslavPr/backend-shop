import { z } from 'zod';
import { IsoDateTime, PositiveInt4 } from '../../shared/limits/index.ts';
import { OrderStatus } from '../order-status/index.ts';

export const MAX_ORDER_ITEMS = 50;
/** The most of one product an order may hold: per line, and summed over lines of one productId. */
export const MAX_ORDER_QUANTITY = 10000;

const CreateOrderLine = z.object({
  productId: PositiveInt4,
  quantity: z.int().min(1).max(MAX_ORDER_QUANTITY),
});

// Business logic merges lines of one product into one order_items row, so the bound applies to the sum.
function isEachProductWithinMaxQuantity(lines: readonly z.infer<typeof CreateOrderLine>[]): boolean {
  const totals = new Map<number, number>();
  for (const { productId, quantity } of lines) {
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return [...totals.values()].every((total) => total <= MAX_ORDER_QUANTITY);
}

export const CreateOrderRequest = z.object({
  items: z
    .array(CreateOrderLine)
    .min(1)
    .max(MAX_ORDER_ITEMS)
    .refine(isEachProductWithinMaxQuantity, {
      message: `quantity summed per productId must not exceed ${String(MAX_ORDER_QUANTITY)}`,
      // A failed line or array check already explains the rejection; one issue per cause.
      when: (payload) => payload.issues.length === 0,
    }),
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
