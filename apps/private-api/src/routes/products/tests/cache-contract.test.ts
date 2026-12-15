import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { CATALOG_GENERATION_KEY, productKey } from '@orders/core';
import type { RedisClient } from '@orders/core';
import { API_KEY_HEADER, ProductDto } from '@orders/contracts';
import { UUID_V4, bodyOf, openTestRedis, truncateAll } from '@orders/core/testing';
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';
import { GENERATION_BEFORE_WRITE, cacheTwoProducts, redisState } from '../../../testing/catalog-cache/index.ts';

// The catalog cache is the only contract between private-api (writes) and public-api (reads): the keys and the
// generation token of @orders/core's catalog-keys. After a committed write the keys it changed are gone and the
// generation holds a new token, so public-api reloads them and drops a value it loaded across the write. This file
// asserts that whole Redis state, read with core's key functions; public-api's routes/products/tests/cache-contract
// asserts its reads from the same state. Neither app imports the other. Refused writes, which leave the state
// untouched, and the same-price PATCH are covered in ../index.test.ts.

const testApp = buildTestApp();
const { app, prisma } = testApp;
let inspector: RedisClient;

async function post(name: string): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/products',
    headers: { [API_KEY_HEADER]: TEST_API_KEY },
    payload: { name, priceMinor: 1 },
  });
}

async function patchPrice(id: number, priceMinor: number): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'PATCH',
    url: `/products/${id}/price`,
    headers: { [API_KEY_HEADER]: TEST_API_KEY },
    payload: { priceMinor },
  });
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
    const cached = await cacheTwoProducts(prisma, inspector);

    const response = await post('New');

    expect(response.statusCode).toBe(201);
    const token = await generation();
    expect(token).not.toBe(GENERATION_BEFORE_WRITE);
    expect(await redisState(inspector)).toEqual({
      [CATALOG_GENERATION_KEY]: token,
      [productKey(cached.a.id)]: cached.entries[productKey(cached.a.id)],
      [productKey(cached.b.id)]: cached.entries[productKey(cached.b.id)],
    });
  });

  it('PATCH /products/:id/price: that product key and the list key are gone, the other product is kept, the generation is a new token', async () => {
    const cached = await cacheTwoProducts(prisma, inspector);

    const response = await patchPrice(cached.a.id, 300);

    expect(response.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(response)).priceMinor).toBe(300);
    const token = await generation();
    expect(token).not.toBe(GENERATION_BEFORE_WRITE);
    expect(await redisState(inspector)).toEqual({
      [CATALOG_GENERATION_KEY]: token,
      [productKey(cached.b.id)]: cached.entries[productKey(cached.b.id)],
    });
  });

  it('every write renews the generation again: a token is never reused by the next write', async () => {
    const cached = await cacheTwoProducts(prisma, inspector);

    const statuses = [(await patchPrice(cached.a.id, 300)).statusCode];
    const first = await generation();
    statuses.push((await post('New')).statusCode);
    const second = await generation();
    statuses.push((await patchPrice(cached.b.id, 400)).statusCode);
    const third = await generation();

    expect(statuses).toEqual([200, 201, 200]);
    expect([first, second, third]).toEqual([
      expect.stringMatching(UUID_V4),
      expect.stringMatching(UUID_V4),
      expect.stringMatching(UUID_V4),
    ]);
    expect(new Set([GENERATION_BEFORE_WRITE, first, second, third]).size).toBe(4);
    expect(await redisState(inspector)).toEqual({ [CATALOG_GENERATION_KEY]: third });
  });
});
