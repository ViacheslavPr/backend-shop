import { z } from 'zod';
import { IsoDateTime, PositiveInt4 } from '../../shared/limits/index.ts';
import { page } from '../../shared/pagination/index.ts';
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

export const CreateOrderRequest = z
  .object({
    items: z
      .array(CreateOrderLine)
      .min(1)
      .max(MAX_ORDER_ITEMS)
      .refine(isEachProductWithinMaxQuantity, {
        message: `quantity summed per productId must not exceed ${String(MAX_ORDER_QUANTITY)}`,
        // A failed line or array check already explains the rejection; one issue per cause.
        when: (payload) => payload.issues.length === 0,
      }),
  })
  .meta({
    id: 'CreateOrderRequest',
    description: `1-${String(MAX_ORDER_ITEMS)} lines. Lines of one productId are merged; their summed quantity must not exceed ${String(MAX_ORDER_QUANTITY)}.`,
    examples: [
      {
        items: [
          { productId: 1, quantity: 2 },
          { productId: 7, quantity: 1 },
        ],
      },
    ],
  });
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

export const OrderItemDto = z
  .object({
    productId: z.int(),
    quantity: z.int(),
    unitPriceMinor: z.int(),
  })
  .meta({
    id: 'OrderItemDto',
    description: 'One order line; unitPriceMinor is the product price (kopecks) when the order was created.',
    examples: [{ productId: 1, quantity: 2, unitPriceMinor: 1299000 }],
  });
export type OrderItemDto = z.infer<typeof OrderItemDto>;

export const OrderDto = z
  .object({
    id: z.int(),
    userId: z.int(),
    status: OrderStatus,
    createdAt: IsoDateTime,
    items: z.array(OrderItemDto),
    totalMinor: z.int(),
  })
  .meta({
    id: 'OrderDto',
    description: 'An order with its lines; totalMinor is the sum of quantity x unitPriceMinor in kopecks.',
    examples: [
      {
        id: 101,
        userId: 42,
        status: 'CREATED',
        createdAt: '2026-12-13T10:15:30.000Z',
        items: [{ productId: 1, quantity: 2, unitPriceMinor: 1299000 }],
        totalMinor: 2598000,
      },
    ],
  });
export type OrderDto = z.infer<typeof OrderDto>;

export const OrderPageDto = page(OrderDto).meta({
  id: 'OrderPageDto',
  description:
    'One page of orders, newest first. nextCursor is an opaque cursor for the next page, null on the last page.',
  examples: [
    {
      items: [
        {
          id: 101,
          userId: 42,
          status: 'CREATED',
          createdAt: '2026-12-13T10:15:30.000Z',
          items: [{ productId: 1, quantity: 2, unitPriceMinor: 1299000 }],
          totalMinor: 2598000,
        },
      ],
      nextCursor: null,
    },
  ],
});
export type OrderPageDto = z.infer<typeof OrderPageDto>;

export const OrderStatusHistoryEntryDto = z
  .object({
    fromStatus: OrderStatus.nullable(),
    toStatus: OrderStatus,
    changedAt: IsoDateTime,
  })
  .meta({
    id: 'OrderStatusHistoryEntryDto',
    description: 'One status change; fromStatus is null for the entry that created the order.',
    examples: [{ fromStatus: null, toStatus: 'CREATED', changedAt: '2026-12-13T10:15:30.000Z' }],
  });
export type OrderStatusHistoryEntryDto = z.infer<typeof OrderStatusHistoryEntryDto>;

export const OrderStatusHistoryDto = z.array(OrderStatusHistoryEntryDto).meta({
  id: 'OrderStatusHistoryDto',
  description: 'Every status change of an order, oldest first.',
  examples: [
    [
      { fromStatus: null, toStatus: 'CREATED', changedAt: '2026-12-13T10:15:30.000Z' },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: '2026-12-13T11:00:00.000Z' },
    ],
  ],
});
export type OrderStatusHistoryDto = z.infer<typeof OrderStatusHistoryDto>;

export const ChangeOrderStatusRequest = z.object({ toStatus: OrderStatus }).meta({
  id: 'ChangeOrderStatusRequest',
  description: 'The next status; only CREATED -> CONFIRMED and CONFIRMED -> SHIPPED are allowed.',
  examples: [{ toStatus: 'CONFIRMED' }],
});
export type ChangeOrderStatusRequest = z.infer<typeof ChangeOrderStatusRequest>;
