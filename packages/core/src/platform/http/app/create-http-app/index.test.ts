import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProblemDetails } from '@orders/contracts';
import { buildTestApp } from '../../../../testing/http/test-app/index.ts';
import { JSON_CONTENT_TYPE } from '../../openapi/build-document/index.ts';

const testApp = buildTestApp();
const { app } = testApp;

beforeAll(async () => {
  app.post('/__test/echo', (request) => ({ body: request.body }));
  app.get('/__test/hello', () => ({ hello: 'world' }));
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('createHttpApp', () => {
  it('serves GET /health as { status: "ok" } with an x-request-id header', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(typeof response.headers['x-request-id']).toBe('string');
  });

  it('lets the caller register its own routes on the returned instance', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/hello' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ hello: 'world' });
    expect(response.headers['x-request-id']).toBeDefined();
  });

  it('answers an unknown route with the ROUTE_NOT_FOUND problem', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' });

    expect(response.statusCode).toBe(404);
    expect(ProblemDetails.parse(response.json())).toMatchObject({ code: 'ROUTE_NOT_FOUND', instance: '/nope' });
  });

  it('has no text/plain parser: such a body is 415, not passed to the handler', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': 'text/plain' },
      payload: 'hello',
    });

    expect(response.statusCode).toBe(415);
    expect(ProblemDetails.parse(response.json())).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('still parses application/json bodies', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': JSON_CONTENT_TYPE },
      payload: JSON.stringify({ a: 1 }),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ body: { a: 1 } });
  });

  it('builds independent instances that do not share routes', async () => {
    const other = buildTestApp();
    try {
      const response = await other.app.inject({ method: 'GET', url: '/__test/hello' });

      expect(response.statusCode).toBe(404);
    } finally {
      await other.close();
    }
  });
});
