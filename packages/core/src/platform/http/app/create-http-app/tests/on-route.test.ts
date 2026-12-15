import { describe, expect, it } from 'vitest';
import { createHttpApp } from '../index.ts';
import { createLogger } from '../../../../logger/create-logger/index.ts';
import { createLogSink } from '../../../../../testing/http/log-sink/index.ts';
import { collectRoutes, routeCollector, routeKey } from '../../../../../testing/http/routes/index.ts';
import { LIVENESS_ROUTES } from '../../health/index.ts';
import type { RouteCollector } from '../../../../../testing/types.ts';

function newApp(onRoute: RouteCollector['onRoute']): ReturnType<typeof createHttpApp> {
  const logger = createLogger({ service: 'on-route-test', level: 'info', destination: createLogSink().destination });
  const readiness = { database: async () => true, cache: async () => true };
  return createHttpApp({ logger, readiness, onRoute });
}

describe('createHttpApp onRoute: sees every route, whatever adds it and when', () => {
  it('records a route added directly on the root before any collector could be attached afterwards', async () => {
    const collector = routeCollector();
    const app = newApp(collector.onRoute);
    try {
      app.post('/sneaky', async () => ({}));
      const late = collectRoutes(app);
      await app.ready();

      expect([collector.routes.map(routeKey).toSorted(), late.map(routeKey).toSorted()]).toEqual([
        [...LIVENESS_ROUTES, 'GET /ready', 'HEAD /ready', 'POST /sneaky'].toSorted(),
        [...LIVENESS_ROUTES, 'GET /ready', 'HEAD /ready'].toSorted(),
      ]);
    } finally {
      await app.close();
    }
  });
});
