import { sha256Hex } from '../../../../shared/sha256-hex/index.ts';
import type { ProductRequestFields } from '../product/index.ts';

/**
 * Canonical idempotency hash of a create-product request: SHA-256 (hex) of JSON `{name, priceMinor}` in that key order.
 * Other fields (the idempotency key itself included) are ignored.
 */
export function computeProductRequestHash(request: ProductRequestFields): string {
  return sha256Hex(JSON.stringify({ name: request.name, priceMinor: request.priceMinor }));
}
