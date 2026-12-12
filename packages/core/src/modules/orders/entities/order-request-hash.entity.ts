import { createHash } from 'node:crypto';
import type { OrderItemRequest } from './order.entity.ts';

/**
 * Canonical idempotency hash of an order request: SHA-256 (hex) of JSON `[{productId, quantity}]` sorted by productId.
 * Extra item fields are ignored; duplicates are not merged here (callers merge first).
 */
export function computeOrderRequestHash(items: readonly OrderItemRequest[]): string {
  const canonical = items
    .map(({ productId, quantity }) => ({ productId, quantity }))
    .toSorted((left, right) => left.productId - right.productId);
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}
