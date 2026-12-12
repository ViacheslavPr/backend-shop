import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HTTPMethods } from 'fastify';
import { ProductDto, ReadinessResponse } from '@orders/contracts';
import {
  UUID_V4,
  bodyOf,
  expectProblem,
  truncateAll,
  unreachableDatabaseUrl,
  unreachableRedisUrl,
  waitForRedisReady,
} from '@orders/core/testing';
import { EXPECTED_API_KEY_CHALLENGE, TEST_API_KEY } from './testing/api-key/index.ts';
import { buildTestApp } from './testing/build-test-app/index.ts';

const WRONG_KEY = 'wrong-private-api-key-0123456789-abcdef';
// Probes stay outside the key guard: an orchestrator calls them without a key.
const PROBE_URLS: readonly string[] = ['/health', '/ready'];
const JSON_CONTENT = /^application\/json/;

/** What one route answered: the route, its status and its www-authenticate challenge. */
interface RouteAnswer {
  readonly route: string;
  readonly status: number;
  readonly challenge: unknown;
}

interface RegisteredRoute {
  readonly method: HTTPMethods;
  readonly url: string;
}

const testApp = buildTestApp();
const { app, prisma } = testApp;

// Collected before ready(): every route the real buildApp registers, whoever adds it later.
const registeredRoutes: RegisteredRoute[] = [];
app.addHook('onRoute', (route) => {
  for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
});

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
});

afterAll(async () => {
  await testApp.close();
});

describe('buildApp on top of createHttpApp', () => {
  it('serves GET /health without a key and with a generated request id', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['x-request-id']).toMatch(UUID_V4);
    expect(response.headers['www-authenticate']).toBeUndefined();
  });

  it('answers an unknown route without a key with ROUTE_NOT_FOUND and no challenge', async () => {
    const response = await app.inject({ method: 'GET', url: '/no/such/route' });

    expectProblem(response, 404, 'ROUTE_NOT_FOUND');
    expect(response.headers['www-authenticate']).toBeUndefined();
  });
});

describe('the API key guard on the real buildApp', () => {
  const NEW_PRODUCT = { name: 'Ticket Moscow - Kazan', priceMinor: 150000 };

  async function seedProduct(): Promise<number> {
    return (await prisma.product.create({ data: { name: 'Seeded', priceMinor: 100 } })).id;
  }

  it.each([
    { name: 'no key', headers: {} },
    { name: 'a wrong key', headers: { 'x-api-key': WRONG_KEY } },
  ])('answers POST /products with $name by 401 UNAUTHORIZED and creates nothing', async ({ headers }) => {
    const response = await app.inject({ method: 'POST', url: '/products', headers, payload: NEW_PRODUCT });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(response.headers['www-authenticate']).toBe(EXPECTED_API_KEY_CHALLENGE);
    expect(await prisma.product.count()).toBe(0);
  });

  it.each([
    { name: 'no key', headers: {} },
    { name: 'a wrong key', headers: { 'x-api-key': WRONG_KEY } },
  ])('answers PATCH /products/:id/price with $name by 401 UNAUTHORIZED and changes nothing', async ({ headers }) => {
    const id = await seedProduct();

    const response = await app.inject({
      method: 'PATCH',
      url: `/products/${id}/price`,
      headers,
      payload: { priceMinor: 999 },
    });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect((await prisma.product.findUniqueOrThrow({ where: { id } })).priceMinor).toBe(100);
    expect(await prisma.outboxEvent.count()).toBe(0);
  });

  it('lets POST /products through with the test key', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/products',
      headers: { 'x-api-key': TEST_API_KEY },
      payload: NEW_PRODUCT,
    });

    expect(response.statusCode).toBe(201);
    expect(ProductDto.parse(bodyOf(response))).toMatchObject(NEW_PRODUCT);
  });

  it('lets PATCH /products/:id/price through with the test key', async () => {
    const id = await seedProduct();

    const response = await app.inject({
      method: 'PATCH',
      url: `/products/${id}/price`,
      headers: { 'x-api-key': TEST_API_KEY },
      payload: { priceMinor: 999 },
    });

    expect(response.statusCode).toBe(200);
    expect(ProductDto.parse(bodyOf(response)).priceMinor).toBe(999);
  });
});

describe('every registered route except /health and /ready requires the key (invariant)', () => {
  it('registers the product routes and both probes (the invariant is not vacuous)', () => {
    expect(registeredRoutes).toEqual(
      expect.arrayContaining([
        { method: 'POST', url: '/products' },
        { method: 'PATCH', url: '/products/:id/price' },
        { method: 'GET', url: '/health' },
        { method: 'GET', url: '/ready' },
      ]),
    );
  });

  it('answers 401 UNAUTHORIZED with the ApiKey challenge to every other route called without a key', async () => {
    const guarded = registeredRoutes.filter((route) => !PROBE_URLS.includes(route.url));
    expect(guarded.length).toBeGreaterThan(0);

    const answers: RouteAnswer[] = [];
    for (const route of guarded) {
      const url = route.url.replace(/:[A-Za-z]+/g, '1');
      const response = await app.inject({ method: route.method, url, payload: '{}', headers: { 'content-type': 'application/json' } });
      answers.push({ route: `${route.method} ${route.url}`, status: response.statusCode, challenge: response.headers['www-authenticate'] });
    }

    expect(answers).toEqual(guarded.map((route) => ({ route: `${route.method} ${route.url}`, status: 401, challenge: EXPECTED_API_KEY_CHALLENGE })));
  });

  it('answers every probe route without a key, never with 401 or a challenge', async () => {
    const probes = registeredRoutes.filter((route) => PROBE_URLS.includes(route.url));

    const answers: RouteAnswer[] = [];
    for (const route of probes) {
      const response = await app.inject({ method: route.method, url: route.url });
      answers.push({ route: `${route.method} ${route.url}`, status: response.statusCode, challenge: response.headers['www-authenticate'] });
    }

    expect(answers).toEqual(probes.map((route) => ({ route: `${route.method} ${route.url}`, status: 200, challenge: undefined })));
  });
});

describe('GET /ready on the real buildApp (outside the key guard)', () => {
  it('answers 200 ready with both checks up on the test database and test Redis, without a key', async () => {
    const response = await app.inject({ method: 'GET', url: '/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(JSON_CONTENT);
    expect(response.json()).toEqual({ status: 'ready', checks: { database: 'up', cache: 'up' } });
    expect(ReadinessResponse.parse(response.json())).toEqual(response.json());
  });

  it('answers 200 ready with the cache down when Redis is on a closed port', async () => {
    const noCache = buildTestApp({ redisUrl: await unreachableRedisUrl() });
    try {
      await noCache.app.ready();

      const response = await noCache.app.inject({ method: 'GET', url: '/ready' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ready', checks: { database: 'up', cache: 'down' } });
    } finally {
      await noCache.close();
    }
  });

  it('answers 503 not_ready with the database down when PostgreSQL is on a closed port', async () => {
    const noDatabase = buildTestApp({ databaseUrl: await unreachableDatabaseUrl() });
    try {
      await noDatabase.app.ready();
      await waitForRedisReady(noDatabase.redis);

      const response = await noDatabase.app.inject({ method: 'GET', url: '/ready' });

      expect(response.statusCode).toBe(503);
      expect(response.headers['content-type']).toMatch(JSON_CONTENT);
      expect(response.json()).toEqual({ status: 'not_ready', checks: { database: 'down', cache: 'up' } });
    } finally {
      await noDatabase.close();
    }
  });
});
