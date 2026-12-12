import type { OrderItemRequest } from '../../../types.ts';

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
