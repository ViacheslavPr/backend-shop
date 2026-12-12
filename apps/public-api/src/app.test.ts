import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HTTPMethods, LightMyRequestResponse } from 'fastify';
import { INT4_MAX, ReadinessResponse } from '@orders/contracts';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '@orders/core/http';
import { UUID_V4, expectProblem, unreachableDatabaseUrl, unreachableRedisUrl } from '@orders/core/testing';
import { signAccessToken } from './auth/access-token/index.ts';
import { TEST_JWT_SECRET, TEST_NOW, buildTestApp } from './testing/build-test-app/index.ts';
import type { TestApp } from './testing/build-test-app/index.ts';

interface RegisteredRoute {
  readonly method: HTTPMethods;
  readonly url: string;
}

interface RouteAnswer {
  readonly route: string;
  readonly status: number;
  readonly challenge: unknown;
}

const JSON_CONTENT = /^application\/json/;

const testApp = buildTestApp();
const { app } = testApp;

// Collected before ready(): every route the real buildApp registers, whoever adds it later.
const registeredRoutes: RegisteredRoute[] = [];
app.addHook('onRoute', (route) => {
  for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
});

const isOrdersRoute = (route: RegisteredRoute): boolean => route.url === '/orders' || route.url.startsWith('/orders/');

// No token, and a body Fastify would refuse (415) if it ever parsed it before the token check.
async function callWithoutToken(route: RegisteredRoute): Promise<LightMyRequestResponse> {
  const url = route.url.replace(/:[A-Za-z]+/g, '1');
  return app.inject({ method: route.method, url, headers: { 'content-type': 'text/plain' }, payload: 'x' });
}

async function answersWithoutToken(routes: readonly RegisteredRoute[]): Promise<RouteAnswer[]> {
  const answers: RouteAnswer[] = [];
  for (const route of routes) {
    const response = await callWithoutToken(route);
    answers.push({ route: `${route.method} ${route.url}`, status: response.statusCode, challenge: response.headers['www-authenticate'] });
  }
  return answers;
}

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('buildApp on top of createHttpApp', () => {
  it('serves GET /health with a generated request id', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['x-request-id']).toMatch(UUID_V4);
  });

  it('answers an unknown route with the ROUTE_NOT_FOUND problem', async () => {
    const response = await app.inject({ method: 'GET', url: '/no/such/route' });

    expectProblem(response, 404, 'ROUTE_NOT_FOUND');
  });

  it('keeps the service routes registered: /products answers, /orders demands a token', async () => {
    const products = await app.inject({ method: 'GET', url: '/products' });
    const orders = await app.inject({ method: 'GET', url: '/orders' });

    expect(products.statusCode).toBe(200);
    expectProblem(orders, 401, 'UNAUTHORIZED');
  });

  it('answers a missing token with the exact pre-extraction 401 body and header', async () => {
    const response = await app.inject({ method: 'GET', url: '/orders', headers: { 'x-request-id': 'no-token' } });

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer');
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Unauthorized',
      status: 401,
      code: 'UNAUTHORIZED',
      detail: 'Authentication required',
      instance: '/orders',
      requestId: 'no-token',
    });
  });

  it('rejects a text/plain body with 415 before it reaches a route', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'content-type': 'text/plain' },
      payload: 'x',
    });

    expectProblem(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
  });
});

describe('every registered /orders* route requires the token (invariant)', () => {
  it('registers the order routes, HEAD included (the invariant is not vacuous)', () => {
    expect(registeredRoutes.filter(isOrdersRoute)).toEqual(
      expect.arrayContaining([
        { method: 'POST', url: '/orders' },
        { method: 'GET', url: '/orders' },
        { method: 'HEAD', url: '/orders' },
        { method: 'GET', url: '/orders/:id' },
        { method: 'HEAD', url: '/orders/:id' },
        { method: 'GET', url: '/orders/:id/history' },
        { method: 'HEAD', url: '/orders/:id/history' },
      ]),
    );
  });

  it('answers 401 with the Bearer challenge to every /orders* route called without a token, before body parsing', async () => {
    const guarded = registeredRoutes.filter(isOrdersRoute);

    const answers = await answersWithoutToken(guarded);

    expect(answers).toEqual(guarded.map((route) => ({ route: `${route.method} ${route.url}`, status: 401, challenge: 'Bearer' })));
  });

  it('leaves every other route open: none answers 401 with the Bearer challenge without a token', async () => {
    const open = registeredRoutes.filter((route) => !isOrdersRoute(route));
    expect(open).toEqual(
      expect.arrayContaining([
        { method: 'GET', url: '/health' },
        { method: 'GET', url: '/ready' },
        { method: 'GET', url: '/products' },
        { method: 'GET', url: '/products/:id' },
        { method: 'POST', url: '/auth/login' },
        { method: 'POST', url: '/auth/register' },
        { method: 'POST', url: '/auth/refresh' },
        { method: 'POST', url: '/auth/logout' },
      ]),
    );

    const answers = await answersWithoutToken(open);

    expect(answers.filter((answer) => answer.status === 401 || answer.challenge !== undefined)).toEqual([]);
  });

  it.each([
    { url: '/health', status: 200 },
    { url: '/ready', status: 200 },
    { url: '/products', status: 200 },
  ])('serves GET $url with $status and no token', async ({ url, status }) => {
    const response = await app.inject({ method: 'GET', url });

    expect(response.statusCode).toBe(status);
    expect(response.headers['www-authenticate']).toBeUndefined();
  });

  it('answers GET /products/:id of a missing product with 404 NOT_FOUND, not 401', async () => {
    const response = await app.inject({ method: 'GET', url: `/products/${String(INT4_MAX)}` });

    expectProblem(response, 404, 'NOT_FOUND');
    expect(response.headers['www-authenticate']).toBeUndefined();
  });
});

describe('GET /ready on the real buildApp', () => {
  it('answers 200 ready with both checks up on the test database and test Redis, without a token', async () => {
    await testApp.redisReady();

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
      await noDatabase.redisReady();

      const response = await noDatabase.app.inject({ method: 'GET', url: '/ready' });

      expect(response.statusCode).toBe(503);
      expect(response.headers['content-type']).toMatch(JSON_CONTENT);
      expect(response.json()).toEqual({ status: 'not_ready', checks: { database: 'down', cache: 'up' } });
    } finally {
      await noDatabase.close();
    }
  });
});

/** A valid request to one database-backed route: it gets past parsing and auth, so only the database can fail it. */
interface DatabaseRequest {
  readonly method: HTTPMethods;
  readonly route: string;
  readonly url: string;
  readonly payload?: Record<string, unknown>;
  readonly needsToken?: boolean;
}

/** What one database-backed route answered, comparable as a whole. */
interface DatabaseAnswer {
  readonly route: string;
  readonly status: number;
  readonly retryAfter: unknown;
  readonly body: unknown;
}

const PROBE_URLS: readonly string[] = ['/health', '/ready'];
const CREDENTIALS = { email: 'db-down@example.com', password: 'correct-horse-battery' };
const REFRESH = { refreshToken: 'any-refresh-token' };

const DATABASE_REQUESTS: readonly DatabaseRequest[] = [
  { method: 'POST', route: '/auth/register', url: '/auth/register', payload: { ...CREDENTIALS, name: 'Db Down' } },
  { method: 'POST', route: '/auth/login', url: '/auth/login', payload: CREDENTIALS },
  { method: 'POST', route: '/auth/refresh', url: '/auth/refresh', payload: REFRESH },
  { method: 'POST', route: '/auth/logout', url: '/auth/logout', payload: REFRESH },
  ...(['GET', 'HEAD'] as const).flatMap((method) => [
    { method, route: '/products', url: '/products' },
    { method, route: '/products/:id', url: '/products/1' },
    { method, route: '/orders', url: '/orders', needsToken: true },
    { method, route: '/orders/:id', url: '/orders/1', needsToken: true },
    { method, route: '/orders/:id/history', url: '/orders/1/history', needsToken: true },
  ]),
  { method: 'POST', route: '/orders', url: '/orders', payload: { items: [{ productId: 1, quantity: 1 }] }, needsToken: true },
];

const routeKey = (route: { readonly method: HTTPMethods; readonly url: string }): string => `${route.method} ${route.url}`;

async function headersFor(request: DatabaseRequest, requestId: string): Promise<Record<string, string>> {
  const token = await signAccessToken(TEST_JWT_SECRET, { userId: 1, now: TEST_NOW });
  const base = { 'x-request-id': requestId, 'idempotency-key': 'db-down-key' };
  return request.needsToken === true ? { ...base, authorization: `Bearer ${token}` } : base;
}

async function answerOf(target: TestApp, request: DatabaseRequest, requestId: string): Promise<DatabaseAnswer> {
  const headers = await headersFor(request, requestId);
  const response = await target.app.inject({ method: request.method, url: request.url, headers, payload: request.payload });
  return {
    route: routeKey({ method: request.method, url: request.route }),
    status: response.statusCode,
    retryAfter: response.headers['retry-after'],
    body: response.body === '' ? '' : response.json(),
  };
}

// HEAD answers carry the status and headers of GET, never a body.
function expectedAnswer(request: DatabaseRequest, requestId: string): DatabaseAnswer {
  const problem = {
    type: 'about:blank',
    title: 'Service Unavailable',
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
    detail: 'Database unavailable',
    instance: request.url,
    requestId,
  };
  return {
    route: routeKey({ method: request.method, url: request.route }),
    status: 503,
    retryAfter: String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS),
    body: request.method === 'HEAD' ? '' : problem,
  };
}

/** Runs `use` against the real buildApp on a closed PostgreSQL port, with the routes it registered. */
async function withNoDatabase(
  redisUrl: string | undefined,
  use: (target: TestApp, routes: readonly RegisteredRoute[]) => Promise<void>,
): Promise<void> {
  const target = buildTestApp({ databaseUrl: await unreachableDatabaseUrl(), redisUrl });
  const routes: RegisteredRoute[] = [];
  target.app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) routes.push({ method, url: route.url });
  });
  try {
    await target.app.ready();
    await use(target, routes);
  } finally {
    await target.close();
  }
}

describe('every database-backed route answers 503 while PostgreSQL is down (invariant)', () => {
  it('covers every registered route but the probes, HEAD included (the invariant is not vacuous)', async () => {
    await withNoDatabase(undefined, async (_target, routes) => {
      const registered = routes.filter((route) => !PROBE_URLS.includes(route.url)).map(routeKey);

      expect(registered.toSorted()).toEqual(DATABASE_REQUESTS.map((request) => routeKey({ method: request.method, url: request.route })).toSorted());
    });
  });

  it('answers each one with 503 SERVICE_UNAVAILABLE, Retry-After and a body that names no host, and logs the cause', async () => {
    await withNoDatabase(undefined, async (target) => {
      // Arrange: a cached catalogue would answer without the database.
      await target.flushRedis();

      // Act
      const answers: DatabaseAnswer[] = [];
      for (const [index, request] of DATABASE_REQUESTS.entries()) answers.push(await answerOf(target, request, `db-down-${String(index)}`));

      // Assert
      expect(answers).toEqual(DATABASE_REQUESTS.map((request, index) => expectedAnswer(request, `db-down-${String(index)}`)));
      const logged = target.logLines().filter((line) => line['msg'] === 'Unhandled error');
      expect(logged).toHaveLength(DATABASE_REQUESTS.length);
      expect(JSON.stringify(logged)).toContain("Can't reach database server at 127.0.0.1");
    });
  });

  it('answers 503 too when Redis is down as well: the cache stays fail-soft and falls through to PostgreSQL', async () => {
    await withNoDatabase(await unreachableRedisUrl(), async (target) => {
      const response = await target.app.inject({ method: 'GET', url: '/products' });

      const problem = expectProblem(response, 503, 'SERVICE_UNAVAILABLE');
      expect(problem.detail).toBe('Database unavailable');
      expect(response.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
    });
  });
});
