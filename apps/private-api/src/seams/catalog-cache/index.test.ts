import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createRedisClient, productKey, productListKey } from '@orders/core';
import type { RedisClient } from '@orders/core';
import { TEST_NOW, openTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { API_KEY_HEADER, ProductDto } from '@orders/contracts';
import { truncateAll } from '@orders/core/testing';
import { bodyOf } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { buildApp as buildPublicApp } from '@orders/public-api/app';
import { TEST_API_KEY } from '../../testing/api-key/index.ts';
import { buildTestApp } from '../../testing/build-test-app/index.ts';

const SEAM_JWT_SECRET = 'seam-test-secret-seam-test-secret-0123456789';
const FIXED_NOW = TEST_NOW;
const ProductList = z.array(ProductDto);

// Both apps share one orders_test database and one Redis DB 15, like two processes in production.
const privateApp = buildTestApp();
// public-api is a separate process in production, so it gets its own Redis client, not private-api's.
const publicRedis = createRedisClient(testRedisUrl, { warn: () => undefined });
const publicApp = buildPublicApp({
  prisma: privateApp.prisma,
  logger: createLogger({ service: 'public-api-seam-test', level: 'warn', destination: { write: () => undefined } }),
  redis: publicRedis,
  jwtSecret: SEAM_JWT_SECRET,
  now: () => FIXED_NOW,
});
let inspector: RedisClient;

async function publicList(): Promise<ProductDto[]> {
  const response = await publicApp.inject({ method: 'GET', url: '/products' });
  expect(response.statusCode).toBe(200);
  return ProductList.parse(bodyOf(response));
}

async function publicOne(id: number): Promise<ProductDto> {
  const response = await publicApp.inject({ method: 'GET', url: `/products/${id}` });
  expect(response.statusCode).toBe(200);
  return ProductDto.parse(bodyOf(response));
}

beforeAll(async () => {
  inspector = await openTestRedis();
  await waitForRedisReady(publicRedis);
  await Promise.all([privateApp.app.ready(), publicApp.ready()]);
});

beforeEach(async () => {
  await truncateAll();
  await privateApp.flushRedis();
});

afterAll(async () => {
  inspector.disconnect();
  await publicApp.close();
  publicRedis.disconnect();
  await privateApp.close();
});

describe('private-api writes become visible through public-api immediately', () => {
  it('shows a price changed via PATCH in public GET /products and GET /products/:id, although both were cached', async () => {
    const product = await privateApp.prisma.product.create({ data: { name: 'Ticket', priceMinor: 100 } });
    // Only the ProductDto columns: the idempotency bookkeeping of the row is not part of the public product.
    const other = await privateApp.prisma.product.create({
      data: { name: 'Other', priceMinor: 900 },
      select: { id: true, name: true, priceMinor: true, createdAt: true, updatedAt: true },
    });
    expect((await publicList()).map((item) => item.priceMinor)).toEqual([100, 900]);
    expect((await publicOne(product.id)).priceMinor).toBe(100);
    expect(await inspector.exists(productListKey(), productKey(product.id))).toBe(2);
    // A change behind the cache stays invisible: the next public GETs really are cache hits.
    await privateApp.prisma.product.update({ where: { id: product.id }, data: { priceMinor: 777 } });
    expect((await publicList()).map((item) => item.priceMinor)).toEqual([100, 900]);
    expect((await publicOne(product.id)).priceMinor).toBe(100);

    const patched = await privateApp.app.inject({
      method: 'PATCH',
      url: `/products/${product.id}/price`,
      headers: { [API_KEY_HEADER]: TEST_API_KEY },
      payload: { priceMinor: 555 },
    });

    expect(patched.statusCode).toBe(200);
    const patchedDto = ProductDto.parse(bodyOf(patched));
    expect(patchedDto.priceMinor).toBe(555);
    expect(await publicOne(product.id)).toEqual(patchedDto);
    expect(await publicList()).toEqual([patchedDto, { ...other, createdAt: other.createdAt.toISOString(), updatedAt: other.updatedAt.toISOString() }]);
  });

  it('shows a product created via POST in public GET /products although the list was cached', async () => {
    const seeded = await privateApp.prisma.product.create({ data: { name: 'Seeded', priceMinor: 1 } });
    expect((await publicList()).map((item) => item.id)).toEqual([seeded.id]);
    expect(await inspector.exists(productListKey())).toBe(1);

    const created = await privateApp.app.inject({
      method: 'POST',
      url: '/products',
      headers: { [API_KEY_HEADER]: TEST_API_KEY },
      payload: { name: 'Brand new', priceMinor: 4200 },
    });

    expect(created.statusCode).toBe(201);
    const createdDto = ProductDto.parse(bodyOf(created));
    const list = await publicList();
    expect(list.map((item) => item.id)).toEqual([seeded.id, createdDto.id]);
    expect(list[1]).toEqual(createdDto);
    expect(await publicOne(createdDto.id)).toEqual(createdDto);
  });
});
