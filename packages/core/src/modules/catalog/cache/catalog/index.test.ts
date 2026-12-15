import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import type { ProductDto } from '@orders/contracts';
import {
  CATALOG_TTL_SECONDS,
  NotFoundError,
  cachedProduct,
  cachedProductList,
  createRedisClient,
  productKey,
  productListKey,
} from '../../../../index.ts';
import { flushTestRedis, testRedisUrl } from '../../../../testing/redis/index.ts';
import { plainClient, recordingLog, redisTracker, waitReady } from '../../../../testing/redis/redis/index.ts';
import { productFixture } from '../../../../testing/redis/product/index.ts';
import { rejectionOf } from '../../../../testing/rejection-of/index.ts';

const clients = redisTracker();
const { track } = clients;

let redis: Redis;
let inspector: Redis;

beforeEach(async () => {
  inspector = track(plainClient(testRedisUrl));
  redis = track(createRedisClient(testRedisUrl, recordingLog()));
  await waitReady(redis);
  await flushTestRedis(inspector);
});

afterEach(() => {
  clients.releaseAll();
});

describe('catalog cache', () => {
  it('uses a 60 second ttl', () => {
    // Assert
    expect(CATALOG_TTL_SECONDS).toBe(60);
  });

  it('caches the product list under the list key with ttl 1..60 and serves the repeat from cache', async () => {
    // Arrange
    const products = [productFixture(1, 100), productFixture(2, 200)];
    const deps = { redis, log: recordingLog() };

    // Act
    const first = await cachedProductList(deps, async () => products);
    const load = vi.fn<() => Promise<ProductDto[]>>(async () => [productFixture(3, 300)]);
    const second = await cachedProductList(deps, load);

    // Assert
    expect(first).toEqual(products);
    expect(second).toEqual(products);
    expect(load).not.toHaveBeenCalled();
    expect(JSON.parse((await inspector.get(productListKey())) ?? 'null')).toEqual(products);
    const ttl = await inspector.ttl(productListKey());
    expect(ttl).toBeGreaterThanOrEqual(1);
    expect(ttl).toBeLessThanOrEqual(CATALOG_TTL_SECONDS);
    expect(deps.log.entries).toEqual([]);
  });

  it('caches an empty product list (an empty array is a valid hit)', async () => {
    // Arrange
    const deps = { redis, log: recordingLog() };
    const load = vi.fn<() => Promise<ProductDto[]>>(async () => []);

    // Act
    await cachedProductList(deps, load);
    const second = await cachedProductList(deps, load);

    // Assert
    expect(second).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await inspector.get(productListKey())).toBe('[]');
  });

  it('caches one product under its own key with ttl 1..60 and leaves the list key absent', async () => {
    // Arrange
    const product = productFixture(5, 500);
    const deps = { redis, log: recordingLog() };

    // Act
    const first = await cachedProduct(deps, 5, async () => product);
    const load = vi.fn<() => Promise<ProductDto>>(async () => productFixture(5, 999));
    const second = await cachedProduct(deps, 5, load);

    // Assert
    expect(first).toEqual(product);
    expect(second).toEqual(product);
    expect(load).not.toHaveBeenCalled();
    expect(JSON.parse((await inspector.get(productKey(5))) ?? 'null')).toEqual(product);
    expect(await inspector.keys('*')).toEqual([productKey(5)]);
    const ttl = await inspector.ttl(productKey(5));
    expect(ttl).toBeGreaterThanOrEqual(1);
    expect(ttl).toBeLessThanOrEqual(CATALOG_TTL_SECONDS);
  });

  it('does not cache a missing product: NotFoundError reaches the caller, key absent, retry loads again', async () => {
    // Arrange
    const deps = { redis, log: recordingLog() };
    const notFound = new NotFoundError('product');
    const load = vi.fn<() => Promise<ProductDto>>(async () => {
      throw notFound;
    });

    // Act
    const first = await rejectionOf(cachedProduct(deps, 9, load));
    const second = await rejectionOf(cachedProduct(deps, 9, load));

    // Assert
    expect(first).toBe(notFound);
    expect(second).toBe(notFound);
    expect(load).toHaveBeenCalledTimes(2);
    expect(await inspector.exists(productKey(9))).toBe(0);
  });

  it('treats a list value stored under a product key as invalid and reloads', async () => {
    // Arrange
    await inspector.set(productKey(5), JSON.stringify([productFixture(5, 500)]));
    const deps = { redis, log: recordingLog() };
    const product = productFixture(5, 700);

    // Act
    const result = await cachedProduct(deps, 5, async () => product);

    // Assert
    expect(result).toEqual(product);
    expect(deps.log.entries).toEqual([
      { context: { op: 'decode', key: productKey(5) }, message: 'cache entry invalid' },
    ]);
  });
});
