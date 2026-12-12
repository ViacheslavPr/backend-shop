import { sha256Hex } from '../../../../shared/sha256-hex/index.ts';
import type { OrderItemRequest } from '../order/index.ts';

/**
 * Canonical idempotency hash of an order request: SHA-256 (hex) of JSON `[{productId, quantity}]` sorted by productId.
 * Extra item fields are ignored; duplicates are not merged here (callers merge first).
 */
export function computeOrderRequestHash(items: readonly OrderItemRequest[]): string {
  const canonical = items
    .map(({ productId, quantity }) => ({ productId, quantity }))
    .toSorted((left, right) => left.productId - right.productId);
  return sha256Hex(JSON.stringify(canonical));
}
