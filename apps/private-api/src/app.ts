import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { pingCache, pingDatabase } from '@orders/core';
import { createHttpApp } from '@orders/core/http';
import { digestApiKey } from './auth/api-key/index.ts';
import { requireApiKey } from './auth/require-api-key/index.ts';
import { orderRoutes } from './routes/orders/index.ts';
import { productRoutes } from './routes/products/index.ts';
import type { AppDeps } from './types.ts';

export type { AppDeps } from './types.ts';

// Every business route lives in this plugin so the key check covers it; /health, /ready and 404 stay outside.
// Routes are added only via scope.register, after the hook, so none can escape the guard.
function guardedRoutes(deps: AppDeps): FastifyPluginAsync {
  return async (scope) => {
    scope.addHook('onRequest', requireApiKey(digestApiKey(deps.apiKey)));
    await scope.register(productRoutes(deps));
    await scope.register(orderRoutes(deps));
  };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = createHttpApp({
    logger: deps.logger,
    readiness: { database: () => pingDatabase(deps.prisma), cache: () => pingCache(deps.redis) },
    ...(deps.onRoute === undefined ? {} : { onRoute: deps.onRoute }),
  });

  void app.register(guardedRoutes(deps));

  return app;
}
