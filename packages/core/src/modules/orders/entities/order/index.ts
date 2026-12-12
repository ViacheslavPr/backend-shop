import type { OrderStatus } from '@orders/contracts';

export interface OrderItem {
  readonly productId: number;
  readonly quantity: number;
  readonly unitPriceMinor: number;
}

/** An order as scenarios return it: items sorted by productId, totalMinor summed in SQL and checked as a safe integer. */
export interface Order {
  readonly id: number;
  readonly userId: number;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly items: readonly OrderItem[];
  readonly totalMinor: number;
}

export interface OrderItemRequest {
  readonly productId: number;
  readonly quantity: number;
}

/** Lines of one product become one line with the summed quantity (PK (order_id, product_id)); sorted by productId. */
export function mergeOrderItems(items: readonly OrderItemRequest[]): readonly OrderItemRequest[] {
  const quantities = new Map<number, number>();
  for (const { productId, quantity } of items) {
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
  }
  return [...quantities]
    .map(([productId, quantity]) => ({ productId, quantity }))
    .toSorted((left, right) => left.productId - right.productId);
}
