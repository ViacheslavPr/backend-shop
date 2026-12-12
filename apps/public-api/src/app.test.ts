import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UUID_V4, expectProblem } from '@orders/core/testing';
import { buildTestApp } from './testing/build-test-app/index.ts';

const testApp = buildTestApp();
const { app } = testApp;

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
