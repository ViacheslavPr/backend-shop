import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { CATALOG_GENERATION_KEY, cachedProduct, cachedProductList, invalidateProductList, productKey, productListKey } from '@orders/core';
import { API_KEY_HEADER, EVENT_VERSION, INT4_MAX, MAX_PRODUCT_NAME_LENGTH, ProblemDetails, ProductDto, ProductPriceChangedPayload } from '@orders/contracts';
import { truncateAll } from '@orders/core/testing';
import { LEVEL_WARN, bodyOf, expectProblem, freePort } from '@orders/core/testing';
import { TEST_API_KEY } from '../../testing/api-key/index.ts';
import { buildTestApp } from '../../testing/build-test-app/index.ts';
import { cacheDepsOf, openTestRedis } from '../../testing/test-redis/index.ts';

const SEED_UPDATED_AT = new Date('2026-01-01T00:00:00.000Z');

const testApp = buildTestApp();
const { app, prisma } = testApp;
let inspector: Awaited<ReturnType<typeof openTestRedis>>;

const KEY_HEADERS = { [API_KEY_HEADER]: TEST_API_KEY };

function issuePaths(response: LightMyRequestResponse): (string | number)[][] {
  const problem = ProblemDetails.parse(bodyOf(response));
  const details = z.object({ issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) })) }).parse(problem.details);
  return details.issues.map((issue) => issue.path);
}

async function post(payload: unknown): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'POST', url: '/products', headers: { ...KEY_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

async function patch(id: string | number, payload: unknown): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'PATCH',
    url: `/products/${id}/price`,
    headers: { ...KEY_HEADERS, 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

async function seedProduct(name: string, priceMinor: number): Promise<ProductDto> {
  const row = await prisma.product.create({ data: { name, priceMinor, updatedAt: SEED_UPDATED_AT } });
  return toDto(row);
}

function toDto(row: { id: number; name: string; priceMinor: number; createdAt: Date; updatedAt: Date }): ProductDto {
  return {
    id: row.id,
    name: row.name,
    priceMinor: row.priceMinor,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function outbox(): Promise<{ type: string; version: number; payload: unknown; processedAt: Date | null }[]> {
  const rows = await prisma.outboxEvent.findMany({ orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  return rows.map((row) => ({ type: row.type, version: row.version, payload: row.payload, processedAt: row.processedAt }));
}

async function dbProducts(): Promise<ProductDto[]> {
  return (await prisma.product.findMany({ orderBy: { id: 'asc' } })).map(toDto);
}

beforeAll(async () => {
  inspector = await openTestRedis();
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  testApp.rawLines.length = 0;
});

afterAll(async () => {
  inspector.disconnect();
  await testApp.close();
});

describe('POST /products', () => {
  it('creates the product: 201, a ProductDto equal to the DB row and to the request, exactly one product.created event', async () => {
    const response = await post({ name: 'Ticket Moscow - Kazan', priceMinor: 150000 });

    expect(response.statusCode).toBe(201);
    const dto = ProductDto.parse(bodyOf(response));
    expect(dto).toMatchObject({ name: 'Ticket Moscow - Kazan', priceMinor: 150000 });
    expect(await dbProducts()).toEqual([dto]);
    expect(await outbox()).toEqual([
      { type: 'product.created', version: EVENT_VERSION, payload: { productId: dto.id }, processedAt: null },
    ]);
  });

  it.each([
    { name: 'a 1-character name', body: { name: 'a', priceMinor: 100 } },
    { name: 'a 200-character name', body: { name: 'n'.repeat(MAX_PRODUCT_NAME_LENGTH), priceMinor: 100 } },
    { name: 'price 0', body: { name: 'Free', priceMinor: 0 } },
    { name: 'price int4 max', body: { name: 'Max', priceMinor: INT4_MAX } },
  ])('accepts $name (last valid value)', async ({ body }) => {
    const response = await post(body);

    expect(response.statusCode).toBe(201);
    expect(await dbProducts()).toEqual([ProductDto.parse(bodyOf(response))]);
    expect(ProductDto.parse(bodyOf(response))).toMatchObject(body);
  });

  it.each([
    { name: 'a 201-character name', body: { name: 'n'.repeat(MAX_PRODUCT_NAME_LENGTH + 1), priceMinor: 100 }, path: ['name'] },
    { name: 'an empty name', body: { name: '', priceMinor: 100 }, path: ['name'] },
    { name: 'a missing name', body: { priceMinor: 100 }, path: ['name'] },
    { name: 'price -1', body: { name: 'x', priceMinor: -1 }, path: ['priceMinor'] },
    { name: 'price int4 max + 1', body: { name: 'x', priceMinor: INT4_MAX + 1 }, path: ['priceMinor'] },
    { name: 'price 1.5', body: { name: 'x', priceMinor: 1.5 }, path: ['priceMinor'] },
    { name: 'a string price "100"', body: { name: 'x', priceMinor: '100' }, path: ['priceMinor'] },
    { name: 'a missing price', body: { name: 'x' }, path: ['priceMinor'] },
  ])('rejects $name with 400 VALIDATION_FAILED and creates nothing', async ({ body, path }) => {
    const response = await post(body);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([path]);
    expect(await dbProducts()).toEqual([]);
    expect(await outbox()).toEqual([]);
  });

  it('rejects a request without a body with 400 VALIDATION_FAILED and creates nothing', async () => {
    const response = await app.inject({ method: 'POST', url: '/products', headers: KEY_HEADERS });

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(await dbProducts()).toEqual([]);
  });

  it('rejects text/plain with 415 UNSUPPORTED_MEDIA_TYPE and creates nothing', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/products',
      headers: { ...KEY_HEADERS, 'content-type': 'text/plain' },
      payload: 'name=x',
    });

    expectProblem(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect(await dbProducts()).toEqual([]);
  });

  it('answers 401 (not 400) to an invalid body without a key and creates nothing', async () => {
    const response = await app.inject({ method: 'POST', url: '/products', payload: { name: '', priceMinor: -1 } });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(await dbProducts()).toEqual([]);
  });
});

describe('PATCH /products/:id/price', () => {
  it('changes the price: 200, updatedAt moves forward, exactly one product.price_changed event', async () => {
    const seeded = await seedProduct('Ticket', 100);
    const other = await seedProduct('Other', 555);

    const response = await patch(seeded.id, { priceMinor: 250 });

    expect(response.statusCode).toBe(200);
    const dto = ProductDto.parse(bodyOf(response));
    expect(dto).toEqual({ ...seeded, priceMinor: 250, updatedAt: dto.updatedAt });
    expect(new Date(dto.updatedAt).getTime()).toBeGreaterThan(SEED_UPDATED_AT.getTime());
    expect(await dbProducts()).toEqual([dto, other]);
    expect(await outbox()).toEqual([
      {
        type: 'product.price_changed',
        version: EVENT_VERSION,
        payload: { productId: seeded.id, oldPriceMinor: 100, newPriceMinor: 250 },
        processedAt: null,
      },
    ]);
  });

  it.each([
    { name: 'price 0', priceMinor: 0 },
    { name: 'price int4 max', priceMinor: INT4_MAX },
  ])('accepts $name (last valid value) and records it in the event', async ({ priceMinor }) => {
    const seeded = await seedProduct('Ticket', 100);

    const response = await patch(seeded.id, { priceMinor });

    expect(response.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(response)).priceMinor).toBe(priceMinor);
    const events = await outbox();
    expect(events.map((event) => ProductPriceChangedPayload.parse(event.payload))).toEqual([
      { productId: seeded.id, oldPriceMinor: 100, newPriceMinor: priceMinor },
    ]);
  });

  it('answers 200 with the same price: updatedAt untouched, no event', async () => {
    const seeded = await seedProduct('Ticket', 100);

    const response = await patch(seeded.id, { priceMinor: 100 });

    expect(response.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(response))).toEqual(seeded);
    expect(await dbProducts()).toEqual([seeded]);
    expect(await outbox()).toEqual([]);
  });

  it('answers 404 NOT_FOUND {entity: "product"} for the largest valid id that does not exist', async () => {
    const seeded = await seedProduct('Ticket', 100);

    const response = await patch(INT4_MAX, { priceMinor: 5 });

    expect(expectProblem(response, 404, 'NOT_FOUND').details).toEqual({ entity: 'product' });
    expect(await dbProducts()).toEqual([seeded]);
    expect(await outbox()).toEqual([]);
  });

  it.each(['0', '01', String(INT4_MAX + 1), 'abc', '-1'])('rejects id %s with 400 at path ["id"] and changes nothing', async (id) => {
    const seeded = await seedProduct('Ticket', 100);

    const response = await patch(id, { priceMinor: 5 });

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['id']]);
    expect(await dbProducts()).toEqual([seeded]);
    expect(await outbox()).toEqual([]);
  });

  it.each([
    { name: 'price -1', body: { priceMinor: -1 } },
    { name: 'price int4 max + 1', body: { priceMinor: INT4_MAX + 1 } },
    { name: 'price 1.5', body: { priceMinor: 1.5 } },
    { name: 'a string price', body: { priceMinor: '100' } },
    { name: 'a missing price', body: {} },
  ])('rejects $name with 400 at path ["priceMinor"] and leaves the product unchanged', async ({ body }) => {
    const seeded = await seedProduct('Ticket', 100);

    const response = await patch(seeded.id, body);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['priceMinor']]);
    expect(await dbProducts()).toEqual([seeded]);
    expect(await outbox()).toEqual([]);
  });

  it('rejects text/plain with 415 and leaves the product unchanged', async () => {
    const seeded = await seedProduct('Ticket', 100);

    const response = await app.inject({
      method: 'PATCH',
      url: `/products/${seeded.id}/price`,
      headers: { ...KEY_HEADERS, 'content-type': 'text/plain' },
      payload: 'priceMinor=5',
    });

    expectProblem(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect(await dbProducts()).toEqual([seeded]);
  });

  it('serializes concurrent changes: two events chained old -> new, DB holds the last event price', async () => {
    const seeded = await seedProduct('Ticket', 50);

    const [first, second] = await Promise.all([patch(seeded.id, { priceMinor: 100 }), patch(seeded.id, { priceMinor: 200 })]);

    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    const events = (await outbox()).map((event) => ProductPriceChangedPayload.parse(event.payload));
    expect(events).toHaveLength(2);
    const [earlier, later] = events;
    expect(earlier?.oldPriceMinor).toBe(50);
    expect(later?.oldPriceMinor).toBe(earlier?.newPriceMinor);
    expect(new Set([earlier?.newPriceMinor, later?.newPriceMinor])).toEqual(new Set([100, 200]));
    expect((await dbProducts())[0]?.priceMinor).toBe(later?.newPriceMinor);
    expect(await inspector.exists(productKey(seeded.id))).toBe(0);
  });
});

describe('cache invalidation after a committed write', () => {
  interface Primed {
    readonly a: ProductDto;
    readonly b: ProductDto;
    readonly generation: string;
    readonly stored: Record<string, string>;
  }

  // Invalidating first gives the catalog a generation token; then both products and the list are read through the cache.
  async function prime(): Promise<Primed> {
    const a = await seedProduct('A', 100);
    const b = await seedProduct('B', 200);
    const deps = cacheDepsOf(inspector);
    await invalidateProductList(deps);
    await cachedProductList(deps, async () => [a, b]);
    await cachedProduct(deps, a.id, async () => a);
    await cachedProduct(deps, b.id, async () => b);
    const generation = await inspector.get(CATALOG_GENERATION_KEY);
    if (generation === null) throw new Error('generation token was not created');
    const keys = [productListKey(), productKey(a.id), productKey(b.id)];
    const stored: Record<string, string> = {};
    for (const key of keys) {
      const value = await inspector.get(key);
      if (value === null) throw new Error(`key ${key} was not primed`);
      stored[key] = value;
    }
    return { a, b, generation, stored };
  }

  async function redisState(keys: readonly string[]): Promise<Record<string, string | null>> {
    const state: Record<string, string | null> = {};
    for (const key of keys) state[key] = await inspector.get(key);
    return state;
  }

  it('POST 201 drops the list key, keeps both product keys, changes the generation', async () => {
    const primed = await prime();

    const response = await post({ name: 'New', priceMinor: 1 });

    expect(response.statusCode).toBe(201);
    expect(await redisState([productListKey(), productKey(primed.a.id), productKey(primed.b.id)])).toEqual({
      [productListKey()]: null,
      [productKey(primed.a.id)]: primed.stored[productKey(primed.a.id)],
      [productKey(primed.b.id)]: primed.stored[productKey(primed.b.id)],
    });
    const generation = await inspector.get(CATALOG_GENERATION_KEY);
    expect(generation).not.toBeNull();
    expect(generation).not.toBe(primed.generation);
  });

  it('PATCH 200 drops the list key and that product key, keeps the other product, changes the generation', async () => {
    const primed = await prime();

    const response = await patch(primed.a.id, { priceMinor: 300 });

    expect(response.statusCode).toBe(200);
    expect(await redisState([productListKey(), productKey(primed.a.id), productKey(primed.b.id)])).toEqual({
      [productListKey()]: null,
      [productKey(primed.a.id)]: null,
      [productKey(primed.b.id)]: primed.stored[productKey(primed.b.id)],
    });
    const generation = await inspector.get(CATALOG_GENERATION_KEY);
    expect(generation).not.toBeNull();
    expect(generation).not.toBe(primed.generation);
  });

  it('PATCH with the same price still invalidates (cheap, branch-free)', async () => {
    const primed = await prime();

    const response = await patch(primed.a.id, { priceMinor: 100 });

    expect(response.statusCode).toBe(200);
    expect(await inspector.exists(productListKey(), productKey(primed.a.id))).toBe(0);
    expect(await inspector.get(productKey(primed.b.id))).toBe(primed.stored[productKey(primed.b.id)]);
  });

  type Failure = (primed: Primed) => Promise<LightMyRequestResponse>;
  it.each<{ name: string; status: number; code: string; run: Failure }>([
    { name: 'PATCH with an invalid price (400)', status: 400, code: 'VALIDATION_FAILED', run: async (p) => patch(p.a.id, { priceMinor: -1 }) },
    { name: 'PATCH with an invalid id (400)', status: 400, code: 'VALIDATION_FAILED', run: async () => patch('0', { priceMinor: 5 }) },
    { name: 'PATCH of a missing product (404)', status: 404, code: 'NOT_FOUND', run: async () => patch(INT4_MAX, { priceMinor: 5 }) },
    { name: 'POST with an invalid body (400)', status: 400, code: 'VALIDATION_FAILED', run: async () => post({ name: '', priceMinor: 1 }) },
    {
      name: 'PATCH without a key (401)',
      status: 401,
      code: 'UNAUTHORIZED',
      run: async (p) => app.inject({ method: 'PATCH', url: `/products/${p.a.id}/price`, payload: { priceMinor: 5 } }),
    },
  ])('$name leaves every cache key and the generation untouched', async ({ status, code, run }) => {
    const primed = await prime();
    const keys = [productListKey(), productKey(primed.a.id), productKey(primed.b.id), CATALOG_GENERATION_KEY];

    const response = await run(primed);

    expectProblem(response, status, code);
    expect(await redisState(keys)).toEqual({
      ...primed.stored,
      [CATALOG_GENERATION_KEY]: primed.generation,
    });
  });
});

describe('with an unavailable Redis', () => {
  const closedApp = (async () => buildTestApp({ redisUrl: `redis://127.0.0.1:${await freePort()}/0` }))();

  beforeAll(async () => {
    await (await closedApp).app.ready();
  });

  afterAll(async () => {
    await (await closedApp).close();
  });

  function invalidateWarnings(lines: readonly Record<string, unknown>[], requestId: unknown): Record<string, unknown>[] {
    return lines.filter((line) => line['op'] === 'invalidate' && line['reqId'] === requestId);
  }

  it('POST still answers 201, row and product.created event are committed, and one warn op "invalidate" carries the request id', async () => {
    const { app: down, logLines, rawLines } = await closedApp;
    rawLines.length = 0;

    const response = await down.inject({ method: 'POST', url: '/products', headers: KEY_HEADERS, payload: { name: 'N', priceMinor: 7 } });

    expect(response.statusCode).toBe(201);
    const dto = ProductDto.parse(bodyOf(response));
    expect(await dbProducts()).toEqual([dto]);
    expect(await outbox()).toEqual([
      { type: 'product.created', version: EVENT_VERSION, payload: { productId: dto.id }, processedAt: null },
    ]);
    const requestId = response.headers['x-request-id'];
    expect(invalidateWarnings(logLines(), requestId)).toEqual([
      expect.objectContaining({ level: LEVEL_WARN, op: 'invalidate', reqId: requestId }),
    ]);
  });

  it('PATCH still answers 200, price and event are committed, and one warn op "invalidate" carries the request id', async () => {
    const { app: down, logLines, rawLines } = await closedApp;
    const seeded = await seedProduct('Ticket', 100);
    rawLines.length = 0;

    const response = await down.inject({
      method: 'PATCH',
      url: `/products/${seeded.id}/price`,
      headers: KEY_HEADERS,
      payload: { priceMinor: 300 },
    });

    expect(response.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(response)).priceMinor).toBe(300);
    expect((await dbProducts())[0]?.priceMinor).toBe(300);
    expect((await outbox()).map((event) => event.payload)).toEqual([
      { productId: seeded.id, oldPriceMinor: 100, newPriceMinor: 300 },
    ]);
    const requestId = response.headers['x-request-id'];
    expect(invalidateWarnings(logLines(), requestId)).toEqual([
      expect.objectContaining({ level: LEVEL_WARN, op: 'invalidate', reqId: requestId }),
    ]);
  });

  it('a 404 logs no invalidate warning (nothing was invalidated)', async () => {
    const { app: down, logLines, rawLines } = await closedApp;
    rawLines.length = 0;

    const response = await down.inject({
      method: 'PATCH',
      url: `/products/${INT4_MAX}/price`,
      headers: KEY_HEADERS,
      payload: { priceMinor: 300 },
    });

    expectProblem(response, 404, 'NOT_FOUND');
    expect(invalidateWarnings(logLines(), response.headers['x-request-id'])).toEqual([]);
  });
});
