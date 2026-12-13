import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { CATALOG_GENERATION_KEY, cachedProduct, cachedProductList, productKey, productListKey } from '@orders/core';
import type { Product, RedisClient } from '@orders/core';
import { API_KEY_HEADER, ProductDto } from '@orders/contracts';
import { bodyOf, openTestRedis, truncateAll } from '@orders/core/testing';
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';
import { cacheDepsOf } from '../../../testing/cache-deps/index.ts';

// The catalog cache is the only contract between private-api (writes) and public-api (reads): the keys and the
// generation token of @orders/core's catalog-keys. After a committed write the keys it changed are gone and the
// generation holds a new token, so public-api reloads them and drops a value it loaded across the write. This file
// asserts that whole Redis state, read with core's key functions; public-api's routes/products/tests/cache-contract
// asserts its reads from the same state. Neither app imports the other. Refused writes, which leave the state
// untouched, and the same-price PATCH are covered in ../index.test.ts.

const GENERATION_BEFORE = 'generation-before-write';

const testApp = buildTestApp();
const { app, prisma } = testApp;
let inspector: RedisClient;

interface Cached {
  readonly a: number;
  readonly b: number;
  /** The value public-api stored under each key before the write. */
  readonly entries: Record<string, string>;
}

function toDto(row: Product): ProductDto {
  return { id: row.id, name: row.name, priceMinor: row.priceMinor, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

/**
 * Two products in the database, both cached alone and in the list under the generation GENERATION_BEFORE, through
 * core's cachedProductList and cachedProduct: the very calls public-api's GET routes make.
 */
async function cacheTwoProducts(): Promise<Cached> {
  const a = toDto(await prisma.product.create({ data: { name: 'A', priceMinor: 100 } }));
  const b = toDto(await prisma.product.create({ data: { name: 'B', priceMinor: 200 } }));
  await inspector.set(CATALOG_GENERATION_KEY, GENERATION_BEFORE);
  const deps = cacheDepsOf(inspector);
  await cachedProductList(deps, async () => [a, b]);
  await cachedProduct(deps, a.id, async () => a);
  await cachedProduct(deps, b.id, async () => b);
  const entries: Record<string, string> = {};
  for (const key of [productListKey(), productKey(a.id), productKey(b.id)]) {
    const value = await inspector.get(key);
    if (value === null) throw new Error(`key ${key} was not cached`);
    entries[key] = value;
  }
  return { a: a.id, b: b.id, entries };
}

/** Every key in the Redis DB with its value: the whole state public-api reads from. */
async function redisState(): Promise<Record<string, string | null>> {
  const keys = (await inspector.keys('*')).sort();
  const state: Record<string, string | null> = {};
  for (const key of keys) state[key] = await inspector.get(key);
  return state;
}

async function post(name: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'POST', url: '/products', headers: { [API_KEY_HEADER]: TEST_API_KEY }, payload: { name, priceMinor: 1 } });
}

async function patchPrice(id: number, priceMinor: number): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'PATCH', url: `/products/${id}/price`, headers: { [API_KEY_HEADER]: TEST_API_KEY }, payload: { priceMinor } });
}

async function generation(): Promise<string> {
  const token = await inspector.get(CATALOG_GENERATION_KEY);
  if (token === null) throw new Error('the generation key is absent');
  return token;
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

describe('the Redis state a committed catalog write leaves for public-api', () => {
  it('POST /products: the list key is gone, both product keys are kept, the generation is a new token', async () => {
    const cached = await cacheTwoProducts();

    const response = await post('New');

    expect(response.statusCode).toBe(201);
    const token = await generation();
    expect(token).not.toBe(GENERATION_BEFORE);
    expect(await redisState()).toEqual({
      [CATALOG_GENERATION_KEY]: token,
      [productKey(cached.a)]: cached.entries[productKey(cached.a)],
      [productKey(cached.b)]: cached.entries[productKey(cached.b)],
    });
  });

  it('PATCH /products/:id/price: that product key and the list key are gone, the other product is kept, the generation is a new token', async () => {
    const cached = await cacheTwoProducts();

    const response = await patchPrice(cached.a, 300);

    expect(response.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(response)).priceMinor).toBe(300);
    const token = await generation();
    expect(token).not.toBe(GENERATION_BEFORE);
    expect(await redisState()).toEqual({
      [CATALOG_GENERATION_KEY]: token,
      [productKey(cached.b)]: cached.entries[productKey(cached.b)],
    });
  });

  it('every write renews the generation again: a token is never reused by the next write', async () => {
    const cached = await cacheTwoProducts();

    const statuses = [(await patchPrice(cached.a, 300)).statusCode];
    const first = await generation();
    statuses.push((await post('New')).statusCode);
    const second = await generation();
    statuses.push((await patchPrice(cached.b, 400)).statusCode);
    const third = await generation();

    expect(statuses).toEqual([200, 201, 200]);
    expect(new Set([GENERATION_BEFORE, first, second, third]).size).toBe(4);
    expect(await redisState()).toEqual({ [CATALOG_GENERATION_KEY]: third });
  });
});
