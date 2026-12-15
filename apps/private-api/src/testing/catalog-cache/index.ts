import { CATALOG_GENERATION_KEY, cachedProduct, cachedProductList, productKey, productListKey } from '@orders/core';
import type { PrismaClient, Product, RedisClient } from '@orders/core';
import type { ProductDto } from '@orders/contracts';
import { keysExceptRateLimits } from '@orders/core/testing';
import { cacheDepsOf } from '../cache-deps/index.ts';
import type { CachedCatalog } from '../types.ts';

/** The generation token the catalog holds before the write under test. */
export const GENERATION_BEFORE_WRITE = 'generation-before-write';

function toDto(row: Product): ProductDto {
  return {
    id: row.id,
    name: row.name,
    priceMinor: row.priceMinor,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Two products A and B in the database, both cached alone and in the list under GENERATION_BEFORE_WRITE, through
 * core's cachedProductList and cachedProduct: the very calls public-api's GET routes make.
 */
export async function cacheTwoProducts(prisma: PrismaClient, redis: RedisClient): Promise<CachedCatalog> {
  const a = toDto(await prisma.product.create({ data: { name: 'A', priceMinor: 100 } }));
  const b = toDto(await prisma.product.create({ data: { name: 'B', priceMinor: 200 } }));
  await redis.set(CATALOG_GENERATION_KEY, GENERATION_BEFORE_WRITE);
  const deps = cacheDepsOf(redis);
  await cachedProductList(deps, async () => [a, b]);
  await cachedProduct(deps, a.id, async () => a);
  await cachedProduct(deps, b.id, async () => b);
  const entries: Record<string, string> = {};
  for (const key of [productListKey(), productKey(a.id), productKey(b.id)]) {
    const value = await redis.get(key);
    if (value === null) throw new Error(`key ${key} was not cached`);
    entries[key] = value;
  }
  return { a, b, entries };
}

/**
 * Every key in the Redis DB with its value: the whole state public-api reads from. The rate-limit counters are left
 * out: they are not catalog state, and the request under test moves them.
 */
export async function redisState(redis: RedisClient): Promise<Record<string, string | null>> {
  const keys = (await keysExceptRateLimits(redis)).toSorted();
  const state: Record<string, string | null> = {};
  for (const key of keys) state[key] = await redis.get(key);
  return state;
}
