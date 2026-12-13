import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { collectRoutes, expectedDatabaseUnavailable, routeKey } from './index.ts';
import { DATABASE_UNAVAILABLE_DETAIL } from '../../../platform/http/errors/classify-error/index.ts';
import { SERVICE_UNAVAILABLE_CODE } from '../../../platform/http/errors/problem-code/index.ts';

describe('route helpers of the coverage tests', () => {
  it('collectRoutes records every method of every route registered after the call, before ready()', async () => {
    const app = Fastify();
    const routes = collectRoutes(app);
    app.get('/a', async () => 'a');
    app.route({ method: ['POST', 'PATCH'], url: '/b/:id', handler: async () => 'b' });
    await app.ready();

    expect(routes.map(routeKey)).toEqual(['GET /a', 'HEAD /a', 'POST /b/:id', 'PATCH /b/:id']);
    await app.close();
  });

  it('expectedDatabaseUnavailable is the 503 problem with Retry-After 1, and no body for HEAD', () => {
    const get = expectedDatabaseUnavailable({ method: 'GET', route: '/orders/:id', url: '/orders/1' }, 'req-1');
    const head = expectedDatabaseUnavailable({ method: 'HEAD', route: '/orders/:id', url: '/orders/1' }, 'req-2');

    expect([get, head]).toEqual([
      {
        route: 'GET /orders/:id',
        status: 503,
        retryAfter: '1',
        body: {
          type: 'about:blank',
          title: 'Service Unavailable',
          status: 503,
          code: SERVICE_UNAVAILABLE_CODE,
          detail: DATABASE_UNAVAILABLE_DETAIL,
          instance: '/orders/1',
          requestId: 'req-1',
        },
      },
      { route: 'HEAD /orders/:id', status: 503, retryAfter: '1', body: '' },
    ]);
  });
});
