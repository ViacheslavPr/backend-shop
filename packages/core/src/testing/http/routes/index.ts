import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import {
  DATABASE_UNAVAILABLE_DETAIL,
  DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS,
} from '../../../platform/http/errors/classify-error/index.ts';
import { SERVICE_UNAVAILABLE_CODE } from '../../../platform/http/errors/problem-code/index.ts';
import { SERVICE_UNAVAILABLE } from '../../../platform/http/request/status/index.ts';
import type { DatabaseAnswer, DatabaseRouteRequest, RegisteredRoute, RouteCollector } from '../../types.ts';

/** `METHOD /url`: how the route-coverage tests name a route. */
export function routeKey(route: RegisteredRoute): string {
  return `${route.method} ${route.url}`;
}

/**
 * Every route the app registers from now on, one entry per method. Call it before `ready()`: the array fills as
 * plugins add routes, whoever adds them.
 */
export function collectRoutes(app: FastifyInstance): readonly RegisteredRoute[] {
  const collector = routeCollector();
  app.addHook('onRoute', collector.onRoute);
  return collector.routes;
}

/**
 * An onRoute hook and the routes it records, one entry per method. Hand `onRoute` to createHttpApp (or buildApp) so
 * it is installed before any route: unlike collectRoutes, it then sees the routes added directly on the root too.
 */
export function routeCollector(): RouteCollector {
  const routes: RegisteredRoute[] = [];
  return {
    routes,
    onRoute: (route) => {
      for (const method of [route.method].flat()) routes.push({ method, url: route.url });
    },
  };
}

/** What one database-backed route answered, comparable as a whole (HEAD has no body). */
export function databaseAnswerOf(request: DatabaseRouteRequest, response: LightMyRequestResponse): DatabaseAnswer {
  return {
    route: routeKey({ method: request.method, url: request.route }),
    status: response.statusCode,
    retryAfter: response.headers['retry-after'],
    body: response.body === '' ? '' : response.json(),
  };
}

/** The 503 every database-backed route answers while PostgreSQL is down; HEAD carries the headers of GET, no body. */
export function expectedDatabaseUnavailable(request: DatabaseRouteRequest, requestId: string): DatabaseAnswer {
  const problem = {
    type: 'about:blank',
    title: 'Service Unavailable',
    status: SERVICE_UNAVAILABLE,
    code: SERVICE_UNAVAILABLE_CODE,
    detail: DATABASE_UNAVAILABLE_DETAIL,
    instance: request.url,
    requestId,
  };
  return {
    route: routeKey({ method: request.method, url: request.route }),
    status: SERVICE_UNAVAILABLE,
    retryAfter: String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS),
    body: request.method === 'HEAD' ? '' : problem,
  };
}
