import { z } from 'zod';
import { ProductDto } from '@orders/contracts';
import { productKey, productListKey } from '../catalog-keys/index.ts';
import type { Redis } from 'ioredis';
import { invalidate, invalidateOrThrow } from '../invalidate/index.ts';
import { readThrough } from '../read-through/index.ts';
import type { CacheDeps } from '../../../../platform/cache/types.ts';

export const CATALOG_TTL_SECONDS = 60;

const ProductList = z.array(ProductDto);

export async function cachedProductList(deps: CacheDeps, load: () => Promise<ProductDto[]>): Promise<ProductDto[]> {
  return readThrough(deps, { key: productListKey(), schema: ProductList, ttlSeconds: CATALOG_TTL_SECONDS, load });
}

export async function cachedProduct(
  deps: CacheDeps,
  productId: number,
  load: () => Promise<ProductDto>,
): Promise<ProductDto> {
  return readThrough(deps, { key: productKey(productId), schema: ProductDto, ttlSeconds: CATALOG_TTL_SECONDS, load });
}

export async function invalidateProductList(deps: CacheDeps): Promise<void> {
  await invalidate(deps, [productListKey()]);
}

export async function invalidateProductListOrThrow(redis: Redis): Promise<void> {
  await invalidateOrThrow(redis, [productListKey()]);
}

/** A product change also changes the list it appears in. */
function productCacheKeys(productId: number): string[] {
  return [productKey(productId), productListKey()];
}

export async function invalidateProduct(deps: CacheDeps, productId: number): Promise<void> {
  await invalidate(deps, productCacheKeys(productId));
}

export async function invalidateProductOrThrow(redis: Redis, productId: number): Promise<void> {
  await invalidateOrThrow(redis, productCacheKeys(productId));
}
