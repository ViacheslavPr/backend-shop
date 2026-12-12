/**
 * Catalog cache keys. `v1` is the format version of the cached value: bump it whenever ProductDto changes,
 * so old entries are never decoded with the new schema.
 */
const CATALOG_PREFIX = 'orders:v1:products';

/** Replaced with a fresh random token on every invalidation; a read-through write is skipped if it changed since the read. */
export const CATALOG_GENERATION_KEY = `${CATALOG_PREFIX}:generation`;

export function productListKey(): string {
  return `${CATALOG_PREFIX}:list`;
}

export function productKey(productId: number): string {
  return `${CATALOG_PREFIX}:${productId}`;
}
