import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { pingCache, pingDatabase } from '@orders/core';
import { DOCS_UI_PATH, OPENAPI_JSON_PATH, createHttpApp, docsRoutes } from '@orders/core/http';
import type { RateLimitOptions } from '@orders/core/http';
import { requireUser } from './auth/require-user/index.ts';
import { authRoutes } from './routes/auth/index.ts';
import { orderRoutes } from './routes/orders/index.ts';
import { productRoutes } from './routes/products/index.ts';
import { publicApiDocument } from './routes/operations/index.ts';
import type { PublicAppDeps } from './types.ts';

export type { PublicAppDeps } from './types.ts';

// Every /orders* route lives in this plugin so the token check runs on onRequest, before body parsing.
// Routes are added only via scope.register, after the hook, so none can escape the guard.
function guardedOrderRoutes(deps: PublicAppDeps): FastifyPluginAsync {
  return async (scope) => {
    scope.addHook('onRequest', requireUser(deps));
    await scope.register(orderRoutes(deps));
  };
}

// Counted per client IP in Redis: login and register share the strictest bucket, so alternating them gains nothing.
/** The rate-limit bucket of login and register: the stricter limit against password guessing. */
export const LOGIN_BUCKET = 'credentials';
/** The rate-limit bucket of refresh and logout. */
export const TOKEN_BUCKET = 'session';

function rateLimitOf(deps: PublicAppDeps): RateLimitOptions {
  return {
    redis: deps.redis,
    global: deps.rateLimits.global,
    buckets: [
      { name: LOGIN_BUCKET, limit: deps.rateLimits.credentials, routes: ['POST /auth/login', 'POST /auth/register'] },
      { name: TOKEN_BUCKET, limit: deps.rateLimits.session, routes: ['POST /auth/refresh', 'POST /auth/logout'] },
    ],
    // The API description is exempt like the probes: it is static and costs nothing to serve.
    exemptPaths: [OPENAPI_JSON_PATH, DOCS_UI_PATH],
  };
}

export function buildApp(deps: PublicAppDeps): FastifyInstance {
  const app = createHttpApp({
    logger: deps.logger,
    readiness: { database: () => pingDatabase(deps.prisma), cache: () => pingCache(deps.redis) },
    rateLimit: rateLimitOf(deps),
    trustProxy: deps.trustProxy,
    ...(deps.onRoute === undefined ? {} : { onRoute: deps.onRoute }),
  });

  void app.register(authRoutes(deps));
  void app.register(productRoutes(deps));
  void app.register(guardedOrderRoutes(deps));
  // Open on purpose: the public API describes itself to anyone (Swagger UI on /docs, the JSON on /openapi.json).
  void app.register(docsRoutes({ document: publicApiDocument(), ui: true }));

  return app;
}
