import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { API_KEY_HEADER, ProductDto, ReadinessResponse } from '@orders/contracts';
import { docsRouteKeys } from '@orders/core/http';
import {
  JSON_CONTENT,
  JSON_CONTENT_TYPE,
  UUID_V4,
  bodyOf,
  databaseAnswerOf,
  expectedDatabaseUnavailable,
  expectProblem,
  routeKey,
  truncateAll,
  unreachableDatabaseUrl,
  unreachableRedisUrl,
  waitForRedisReady,
} from '@orders/core/testing';
import { EXPECTED_API_KEY_CHALLENGE, TEST_API_KEY } from './testing/api-key/index.ts';
import { buildTestApp } from './testing/build-test-app/index.ts';
import type { PrivateApiTestApp } from './testing/types.ts';
import type { DatabaseAnswer, DatabaseRouteRequest, RegisteredRoute, RouteAnswer } from '@orders/core/testing';

const WRONG_KEY = 'wrong-private-api-key-0123456789-abcdef';
// Probes stay outside the key guard: an orchestrator calls them without a key.
const PROBE_URLS: readonly string[] = ['/health', '/ready'];

const testApp = buildTestApp();
const { app, prisma } = testApp;

// Collected from the first route on (buildTestApp hands buildApp the collector): every route, the root's own included.
const registeredRoutes = testApp.routes;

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

// Product reads live in public-api. The not-found handler sits on the root app, outside the guarded scope, so the
// key does not change the answer: 404 ROUTE_NOT_FOUND, never 401 and never the domain 404 of a missing product.
describe('GET /products and GET /products/:id are not routes of this app', () => {
  const KEY_CASES = [
    { name: 'with a valid key', headers: { [API_KEY_HEADER]: TEST_API_KEY } },
    { name: 'without a key', headers: {} },
  ] as const;

  async function seededProductId(): Promise<number> {
    return (await prisma.product.create({ data: { name: 'Existing', priceMinor: 100 } })).id;
  }

  describe.each(KEY_CASES)('$name', ({ headers }) => {
    it.each(['GET', 'HEAD'] as const)(
      '%s /products and /products/<existing id> answer 404 without a challenge',
      async (method) => {
        // Arrange: the product exists, so a 404 can only mean "no such route"
        const id = await seededProductId();

        for (const url of ['/products', `/products/${id}`]) {
          // Act
          const response = await app.inject({ method, url, headers: { ...headers, 'x-request-id': 'req-no-route' } });

          // Assert
          expect(response.statusCode).toBe(404);
          expect(response.headers['www-authenticate']).toBeUndefined();
        }
        expect(await prisma.product.count()).toBe(1);
      },
    );

    it('GET /products and /products/<existing id> answer the ROUTE_NOT_FOUND problem', async () => {
      // Arrange: the product exists, so a 404 can only mean "no such route"
      const id = await seededProductId();

      for (const url of ['/products', `/products/${id}`]) {
        // Act
        const response = await app.inject({
          method: 'GET',
          url,
          headers: { ...headers, 'x-request-id': 'req-no-route' },
        });

        // Assert
        expectProblem(response, 404, 'ROUTE_NOT_FOUND');
        expect(response.json()).toEqual({
          type: 'about:blank',
          title: 'Not Found',
          status: 404,
          code: 'ROUTE_NOT_FOUND',
          detail: 'Route not found',
          instance: url,
          requestId: 'req-no-route',
        });
      }
      expect(await prisma.product.count()).toBe(1);
    });
  });
});

describe('the API key guard on the real buildApp', () => {
  const NEW_PRODUCT = { name: 'Ticket Moscow - Kazan', priceMinor: 150000 };

  async function seedProduct(): Promise<number> {
    return (await prisma.product.create({ data: { name: 'Seeded', priceMinor: 100 } })).id;
  }

  it.each([
    { name: 'no key', headers: {} },
    { name: 'a wrong key', headers: { [API_KEY_HEADER]: WRONG_KEY } },
  ])('answers POST /products with $name by 401 UNAUTHORIZED and creates nothing', async ({ headers }) => {
    const response = await app.inject({ method: 'POST', url: '/products', headers, payload: NEW_PRODUCT });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(response.headers['www-authenticate']).toBe(EXPECTED_API_KEY_CHALLENGE);
    expect(await prisma.product.count()).toBe(0);
  });

  it.each([
    { name: 'no key', headers: {} },
    { name: 'a wrong key', headers: { [API_KEY_HEADER]: WRONG_KEY } },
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
      headers: { [API_KEY_HEADER]: TEST_API_KEY },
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
      headers: { [API_KEY_HEADER]: TEST_API_KEY },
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
      const response = await app.inject({
        method: route.method,
        url,
        payload: '{}',
        headers: { 'content-type': JSON_CONTENT_TYPE },
      });
      answers.push({
        route: routeKey(route),
        status: response.statusCode,
        challenge: response.headers['www-authenticate'],
      });
    }

    expect(answers).toEqual(
      guarded.map((route) => ({ route: routeKey(route), status: 401, challenge: EXPECTED_API_KEY_CHALLENGE })),
    );
  });

  it('answers every probe route without a key, never with 401 or a challenge', async () => {
    const probes = registeredRoutes.filter((route) => PROBE_URLS.includes(route.url));

    const answers: RouteAnswer[] = [];
    for (const route of probes) {
      const response = await app.inject({ method: route.method, url: route.url });
      answers.push({
        route: routeKey(route),
        status: response.statusCode,
        challenge: response.headers['www-authenticate'],
      });
    }

    expect(answers).toEqual(probes.map((route) => ({ route: routeKey(route), status: 200, challenge: undefined })));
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

/** A valid, keyed request to one database-backed route: only the database can fail it. */
interface PrivateDatabaseRequest extends DatabaseRouteRequest {
  /** Required query parameters; the problem's `instance` is the path without them. */
  readonly query?: string;
  readonly payload?: Record<string, unknown>;
}

const DATABASE_REQUESTS: readonly PrivateDatabaseRequest[] = [
  { method: 'POST', route: '/products', url: '/products', payload: { name: 'Db Down', priceMinor: 100 } },
  { method: 'PATCH', route: '/products/:id/price', url: '/products/1/price', payload: { priceMinor: 100 } },
  ...(['GET', 'HEAD'] as const).flatMap((method) => [
    { method, route: '/orders', url: '/orders', query: '?status=CREATED' },
    { method, route: '/orders/:id', url: '/orders/1' },
    { method, route: '/orders/:id/history', url: '/orders/1/history' },
  ]),
  { method: 'POST', route: '/orders/:id/status', url: '/orders/1/status', payload: { toStatus: 'CONFIRMED' } },
];

async function answerOf(
  target: PrivateApiTestApp,
  request: PrivateDatabaseRequest,
  requestId: string,
): Promise<DatabaseAnswer> {
  const headers = { [API_KEY_HEADER]: TEST_API_KEY, 'x-request-id': requestId };
  const url = `${request.url}${request.query ?? ''}`;
  const response: LightMyRequestResponse = await target.app.inject({
    method: request.method,
    url,
    headers,
    payload: request.payload,
  });
  return databaseAnswerOf(request, response);
}

/** Runs `use` against the real buildApp on a closed PostgreSQL port, with the routes it registered. */
async function withNoDatabase(
  use: (target: PrivateApiTestApp, routes: readonly RegisteredRoute[]) => Promise<void>,
): Promise<void> {
  const target = buildTestApp({ databaseUrl: await unreachableDatabaseUrl() });
  try {
    await target.app.ready();
    await use(target, target.routes);
  } finally {
    await target.close();
  }
}

describe('every database-backed route answers 503 while PostgreSQL is down (invariant)', () => {
  it('covers every registered route but the probes, HEAD included (the invariant is not vacuous)', async () => {
    await withNoDatabase(async (_target, routes) => {
      // The docs routes serve a document built at startup and never reach the database.
      const registered = routes
        .filter((route) => !PROBE_URLS.includes(route.url))
        .map(routeKey)
        .filter((key) => !docsRouteKeys({ ui: false }).includes(key));

      expect(registered.toSorted()).toEqual(
        DATABASE_REQUESTS.map((request) => routeKey({ method: request.method, url: request.route })).toSorted(),
      );
    });
  });

  it('answers each one with 503 SERVICE_UNAVAILABLE, Retry-After and a body that names no host, and logs the cause', async () => {
    await withNoDatabase(async (target) => {
      // Act
      const answers: DatabaseAnswer[] = [];
      for (const [index, request] of DATABASE_REQUESTS.entries())
        answers.push(await answerOf(target, request, `db-down-${String(index)}`));

      // Assert
      expect(answers).toEqual(
        DATABASE_REQUESTS.map((request, index) => expectedDatabaseUnavailable(request, `db-down-${String(index)}`)),
      );
      const logged = target.logLines().filter((line) => line['msg'] === 'Unhandled error');
      expect(logged).toHaveLength(DATABASE_REQUESTS.length);
      expect(JSON.stringify(logged)).toContain("Can't reach database server at 127.0.0.1");
    });
  });
});
