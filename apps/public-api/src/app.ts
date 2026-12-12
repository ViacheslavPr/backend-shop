import type { FastifyInstance } from 'fastify';
import { createHttpApp } from '@orders/core/http';
import { authRoutes } from './routes/auth.ts';
import { orderRoutes } from './routes/orders.ts';
import { productRoutes } from './routes/products.ts';
import type { AppDeps } from './types.ts';

export type { AppDeps } from './types.ts';

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = createHttpApp({ logger: deps.logger });

  void app.register(authRoutes(deps));
  void app.register(productRoutes(deps));
  void app.register(orderRoutes(deps));

  return app;
}
