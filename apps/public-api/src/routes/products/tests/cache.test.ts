import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CACHE_UNAVAILABLE_MESSAGE, CATALOG_GENERATION_KEY, CATALOG_TTL_SECONDS, productKey, productListKey } from '@orders/core';
import { INT4_MAX, ProductDto } from '@orders/contracts';
import { truncateAll } from '@orders/core/testing';
import { LEVEL_WARN, bodyOf, expectProblem, freePort } from '@orders/core/testing';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';
import { openTestRedis } from '../../../testing/test-redis/index.ts';


const LIST_KEY = 'orders:v1:products:list';

const testApp = buildTestApp();
const { app, prisma } = testApp;
let inspector: Awaited<ReturnType<typeof openTestRedis>>;

async function seedProducts(): Promise<ProductDto[]> {
  const created: ProductDto[] = [];
  for (const data of [
    { name: 'Ticket Moscow - Kazan', priceMinor: 150000 },
    { name: 'Ticket Kazan - Perm', priceMinor: 0 },
  ]) {
    const row = await prisma.product.create({ data });
    created.push({
      id: row.id,
      name: row.name,
      priceMinor: row.priceMinor,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return created;
}

async function storedJson(key: string): Promise<unknown> {
  const text = await inspector.get(key);
  if (text === null) throw new Error(`key ${key} is absent`);
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

beforeAll(async () => {
  inspector = await openTestRedis();
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
});

afterAll(async () => {
  inspector.disconnect();
  await testApp.close();
});

describe('the cache key layout is the one the contract names', () => {
  it('uses orders:v1:products keys', () => {
    expect(productListKey()).toBe(LIST_KEY);
    expect(CATALOG_GENERATION_KEY).toBe('orders:v1:products:generation');
  });
});

describe('GET /products through the cache', () => {
  it('stores the response body under the list key with a TTL of 1..60 seconds', async () => {
    const expected = await seedProducts();

    const response = await app.inject({ method: 'GET', url: '/products' });

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(expected);
    expect(await storedJson(LIST_KEY)).toEqual(bodyOf(response));
    const ttl = await inspector.ttl(LIST_KEY);
    expect(ttl).toBeGreaterThanOrEqual(1);
    expect(ttl).toBeLessThanOrEqual(CATALOG_TTL_SECONDS);
  });

  it('touches no key except the list key (no per-product entry, no generation)', async () => {
    await seedProducts();

    await app.inject({ method: 'GET', url: '/products' });

    expect(await inspector.keys('*')).toEqual([LIST_KEY]);
  });

  it('serves the second answer from the cache: a price changed behind the cache stays invisible', async () => {
    const [first] = await seedProducts();
    const before = await app.inject({ method: 'GET', url: '/products' });

    await prisma.product.update({ where: { id: first?.id ?? 0 }, data: { priceMinor: 999 } });
    const cached = await app.inject({ method: 'GET', url: '/products' });

    expect(cached.statusCode).toBe(200);
    expect(bodyOf(cached)).toEqual(bodyOf(before));
    expect(z.array(ProductDto).parse(bodyOf(cached))[0]?.priceMinor).toBe(150000);
  });

  it('shows the new price after the cache is flushed', async () => {
    const [first] = await seedProducts();
    await app.inject({ method: 'GET', url: '/products' });
    await prisma.product.update({ where: { id: first?.id ?? 0 }, data: { priceMinor: 999 } });

    await testApp.flushRedis();
    const fresh = await app.inject({ method: 'GET', url: '/products' });

    expect(fresh.statusCode).toBe(200);
    expect(z.array(ProductDto).parse(bodyOf(fresh))[0]?.priceMinor).toBe(999);
    expect((await storedJson(LIST_KEY))).toEqual(bodyOf(fresh));
  });

  it('caches an empty catalog as an empty array', async () => {
    const response = await app.inject({ method: 'GET', url: '/products' });

    expect(bodyOf(response)).toEqual([]);
    expect(await storedJson(LIST_KEY)).toEqual([]);
  });
});

describe('GET /products/:id through the cache', () => {
  it('stores the product under orders:v1:products:<id> with a TTL of 1..60 seconds and nothing else', async () => {
    const [first] = await seedProducts();
    const key = `orders:v1:products:${first?.id}`;

    const response = await app.inject({ method: 'GET', url: `/products/${first?.id}` });

    expect(key).toBe(productKey(first?.id ?? 0));
    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(first);
    expect(await storedJson(key)).toEqual(first);
    const ttl = await inspector.ttl(key);
    expect(ttl).toBeGreaterThanOrEqual(1);
    expect(ttl).toBeLessThanOrEqual(CATALOG_TTL_SECONDS);
    expect(await inspector.keys('*')).toEqual([key]);
  });

  it('serves the second answer from the cache and leaves the other product uncached', async () => {
    const [first, second] = await seedProducts();
    const before = await app.inject({ method: 'GET', url: `/products/${first?.id}` });

    await prisma.product.update({ where: { id: first?.id ?? 0 }, data: { priceMinor: 12345 } });
    const cached = await app.inject({ method: 'GET', url: `/products/${first?.id}` });
    const other = await app.inject({ method: 'GET', url: `/products/${second?.id}` });

    expect(bodyOf(cached)).toEqual(bodyOf(before));
    expect(ProductDto.parse(bodyOf(cached)).priceMinor).toBe(150000);
    expect(bodyOf(other)).toEqual(second);
  });

  it('shows the new price after the cache is flushed', async () => {
    const [first] = await seedProducts();
    await app.inject({ method: 'GET', url: `/products/${first?.id}` });
    await prisma.product.update({ where: { id: first?.id ?? 0 }, data: { priceMinor: 12345 } });

    await testApp.flushRedis();
    const fresh = await app.inject({ method: 'GET', url: `/products/${first?.id}` });

    expect(ProductDto.parse(bodyOf(fresh)).priceMinor).toBe(12345);
  });

  it('does not cache a 404: no key, the repeat is 404 too, and a later insert becomes visible', async () => {
    const first = await app.inject({ method: 'GET', url: '/products/7' });
    const keysAfterFirst = await inspector.keys('*');
    const second = await app.inject({ method: 'GET', url: '/products/7' });
    await prisma.product.create({ data: { id: 7, name: 'Late product', priceMinor: 5 } });
    const third = await app.inject({ method: 'GET', url: '/products/7' });

    expect(expectProblem(first, 404, 'NOT_FOUND').details).toEqual({ entity: 'product' });
    expect(keysAfterFirst).toEqual([]);
    expect(expectProblem(second, 404, 'NOT_FOUND').details).toEqual({ entity: 'product' });
    expect(third.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(third)).name).toBe('Late product');
  });

  it('answers 404 for int4 max (the last valid id) and caches nothing', async () => {
    const response = await app.inject({ method: 'GET', url: `/products/${INT4_MAX}` });

    expectProblem(response, 404, 'NOT_FOUND');
    expect(await inspector.dbsize()).toBe(0);
  });

  it.each(['0', '-1', '01', '1e1', 'abc', String(INT4_MAX + 1)])(
    'rejects id %s with 400 VALIDATION_FAILED before the cache is touched (no keys in Redis)',
    async (id) => {
      await seedProducts();

      const response = await app.inject({ method: 'GET', url: `/products/${id}` });

      expectProblem(response, 400, 'VALIDATION_FAILED');
      expect(await inspector.dbsize()).toBe(0);
    },
  );
});

describe('with an unavailable Redis', () => {
  const closedApp = (async () => buildTestApp({ redisUrl: `redis://127.0.0.1:${await freePort()}/0` }))();

  beforeAll(async () => {
    await (await closedApp).app.ready();
  });

  afterAll(async () => {
    await (await closedApp).close();
  });

  it('answers GET /products from the database and logs one warn "cache unavailable" with the request id', async () => {
    const { app: down, logLines, rawLines } = await closedApp;
    const expected = await seedProducts();
    rawLines.length = 0;

    const response = await down.inject({ method: 'GET', url: '/products' });

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(expected);
    const requestId = response.headers['x-request-id'];
    const warnings = logLines().filter((line) => line['msg'] === CACHE_UNAVAILABLE_MESSAGE && line['reqId'] === requestId);
    expect(warnings).toEqual([expect.objectContaining({ level: LEVEL_WARN, msg: CACHE_UNAVAILABLE_MESSAGE, op: 'read', reqId: requestId })]);
  });

  it('answers GET /products/:id from the database and logs the warn with the request id', async () => {
    const { app: down, logLines, rawLines } = await closedApp;
    const [first] = await seedProducts();
    rawLines.length = 0;

    const response = await down.inject({ method: 'GET', url: `/products/${first?.id}` });

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(first);
    const requestId = response.headers['x-request-id'];
    const warnings = logLines().filter((line) => line['msg'] === CACHE_UNAVAILABLE_MESSAGE && line['reqId'] === requestId);
    expect(warnings).toEqual([expect.objectContaining({ level: LEVEL_WARN, op: 'read', reqId: requestId })]);
  });

  it('keeps a missing product a 404 and an invalid id a 400', async () => {
    const { app: down } = await closedApp;

    const missing = await down.inject({ method: 'GET', url: '/products/1' });
    const invalid = await down.inject({ method: 'GET', url: '/products/abc' });

    expect(expectProblem(missing, 404, 'NOT_FOUND').details).toEqual({ entity: 'product' });
    expectProblem(invalid, 400, 'VALIDATION_FAILED');
  });

  it('does not write to the real test Redis (separate client, nothing stored)', async () => {
    const { app: down } = await closedApp;
    await seedProducts();

    await down.inject({ method: 'GET', url: '/products' });

    expect(await inspector.dbsize()).toBe(0);
  });
});

describe('when the Redis client is disconnected in the middle of the app life', () => {
  it('keeps answering 200 with database data on both routes', async () => {
    const own = buildTestApp();
    try {
      await own.app.ready();
      await own.flushRedis();
      const [first] = await seedProducts();
      const warm = await own.app.inject({ method: 'GET', url: '/products' });
      own.rawLines.length = 0;

      own.redis.disconnect();
      await prisma.product.update({ where: { id: first?.id ?? 0 }, data: { priceMinor: 4242 } });
      const list = await own.app.inject({ method: 'GET', url: '/products' });
      const one = await own.app.inject({ method: 'GET', url: `/products/${first?.id}` });

      expect(warm.statusCode).toBe(200);
      expect(list.statusCode).toBe(200);
      expect(z.array(ProductDto).parse(bodyOf(list))[0]?.priceMinor).toBe(4242);
      expect(one.statusCode).toBe(200);
      expect(ProductDto.parse(bodyOf(one)).priceMinor).toBe(4242);
      const requestId = list.headers['x-request-id'];
      expect(
        own.logLines().filter((line) => line['msg'] === CACHE_UNAVAILABLE_MESSAGE && line['reqId'] === requestId),
      ).toEqual([expect.objectContaining({ level: LEVEL_WARN, op: 'read', reqId: requestId })]);
    } finally {
      await own.close();
    }
  });
});
