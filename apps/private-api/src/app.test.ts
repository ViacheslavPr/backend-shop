import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HTTPMethods } from 'fastify';
import { ProductDto } from '@orders/contracts';
import { truncateAll } from '@orders/core/testing';
import { UUID_V4, bodyOf, expectProblem } from '@orders/core/testing';
import { TEST_API_KEY } from './testing/api-key/index.ts';
import { buildTestApp } from './testing/build-test-app/index.ts';

const WRONG_KEY = 'wrong-private-api-key-0123456789-abcdef';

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
  });

  it('answers an unknown route without a key with ROUTE_NOT_FOUND', async () => {
    const response = await app.inject({ method: 'GET', url: '/no/such/route' });

    expectProblem(response, 404, 'ROUTE_NOT_FOUND');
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

describe('every registered route except /health requires the key (invariant)', () => {
  it('registers the product routes (the invariant is not vacuous)', () => {
    expect(registeredRoutes).toEqual(
      expect.arrayContaining([
        { method: 'POST', url: '/products' },
        { method: 'PATCH', url: '/products/:id/price' },
      ]),
    );
  });

  it('answers 401 UNAUTHORIZED to every other route called without a key', async () => {
    const guarded = registeredRoutes.filter((route) => route.url !== '/health');
    expect(guarded.length).toBeGreaterThan(0);

    const answers: { readonly route: string; readonly status: number }[] = [];
    for (const route of guarded) {
      const url = route.url.replace(/:[A-Za-z]+/g, '1');
      const response = await app.inject({ method: route.method, url, payload: '{}', headers: { 'content-type': 'application/json' } });
      answers.push({ route: `${route.method} ${route.url}`, status: response.statusCode });
    }

    expect(answers).toEqual(answers.map((answer) => ({ route: answer.route, status: 401 })));
  });
});
