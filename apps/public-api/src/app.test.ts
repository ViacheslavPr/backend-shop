import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HTTPMethods, LightMyRequestResponse } from 'fastify';
import { INT4_MAX, ReadinessResponse } from '@orders/contracts';
import { UUID_V4, expectProblem, unreachableDatabaseUrl, unreachableRedisUrl } from '@orders/core/testing';
import { buildTestApp } from './testing/build-test-app/index.ts';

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
