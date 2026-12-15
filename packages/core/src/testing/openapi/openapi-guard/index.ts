import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { OpenApiMethodKey } from '../../../platform/http/types.ts';
import type { DocumentValidator, GuardedExchange, GuardedOperation, OpenApiGuardOptions } from '../../types.ts';
import { createDocumentValidator } from '../document-validator/index.ts';
import { operationViolations, unroutedViolations } from '../guard-response-check/index.ts';

const FASTIFY_PARAMETER = /:([A-Za-z0-9_]+)/g;
// Fastify answers HEAD with the GET route, so HEAD is checked against the GET operation.
const METHOD_KEYS: Readonly<Record<string, OpenApiMethodKey>> = {
  GET: 'get',
  HEAD: 'get',
  POST: 'post',
  PUT: 'put',
  PATCH: 'patch',
  DELETE: 'delete',
};

const violations: string[] = [];

/** Routes a test registers itself live under this prefix, so a test route can never hide a real one. */
export const TEST_ROUTE_PREFIX = '/__test';

/** The violations recorded since the last call; the record is emptied. */
export function takeOpenApiViolations(): readonly string[] {
  return violations.splice(0);
}

export const OPENAPI_VIOLATIONS_MESSAGE = 'responses or requests the OpenAPI document does not describe';

/** Empties the record and throws listing every violation in it; the apps' Vitest setup files call it after each test. */
export function expectNoOpenApiViolations(): void {
  const recorded = takeOpenApiViolations();
  if (recorded.length > 0) {
    throw new Error(`${OPENAPI_VIOLATIONS_MESSAGE}:\n${recorded.join('\n')}`);
  }
}

/** `/orders/:id` as the document writes it: `/orders/{id}`. */
export function toOpenApiPath(fastifyUrl: string): string {
  return fastifyUrl.replace(FASTIFY_PARAMETER, '{$1}');
}

function bodyText(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  return Buffer.isBuffer(payload) ? payload.toString('utf8') : '';
}

function documentedOperation(
  options: OpenApiGuardOptions,
  method: string,
  routeUrl: string,
): GuardedOperation | undefined {
  const path = toOpenApiPath(routeUrl);
  const methodKey = METHOD_KEYS[method];
  const operation = methodKey === undefined ? undefined : options.document.paths[path]?.[methodKey];
  return operation === undefined || methodKey === undefined
    ? undefined
    : { operation, pointer: ['paths', path, methodKey] };
}

async function exchangeViolations(exchange: GuardedExchange, options: OpenApiGuardOptions): Promise<readonly string[]> {
  const { method, routeOptions } = exchange.request;
  const routeUrl = routeOptions.url;
  if (routeUrl === undefined) {
    return unroutedViolations(exchange);
  }
  const key = `${method} ${routeUrl}`;
  if (options.undocumentedRoutes.includes(key) || (options.testRoutes ?? []).includes(key)) {
    return [];
  }
  const target = documentedOperation(options, method, routeUrl);
  return target === undefined
    ? [`${exchange.label}: route ${method} ${routeUrl} is not in the document`]
    : operationViolations(exchange, target);
}

function splitRouteKey(route: string): readonly [string, string] {
  const [method = '', url = ''] = route.split(' ');
  return [method, url];
}

// A documented operation listed as undocumented would silently lose every check.
function assertUndocumented(options: OpenApiGuardOptions, route: string): void {
  const [method, url] = splitRouteKey(route);
  if (documentedOperation(options, method, url) !== undefined) {
    throw new Error(`Undocumented route ${route} is in the document: the guard would skip it`);
  }
}

// `GET /__test/me`: a documented route, or one outside the prefix, would let a test hide what the app really serves.
function assertTestRoute(options: OpenApiGuardOptions, route: string): void {
  const [method, url] = splitRouteKey(route);
  if (documentedOperation(options, method, url) !== undefined) {
    throw new Error(`Test route ${route} is in the document: a test may not hide it`);
  }
  if (url !== TEST_ROUTE_PREFIX && !url.startsWith(`${TEST_ROUTE_PREFIX}/`)) {
    throw new Error(`Test route ${route} is not under ${TEST_ROUTE_PREFIX}`);
  }
}

function exchangeOf(
  validator: DocumentValidator,
  request: FastifyRequest,
  reply: FastifyReply,
): Omit<GuardedExchange, 'body'> {
  return { validator, request, reply, label: `${request.method} ${request.url} -> ${String(reply.statusCode)}` };
}

async function recordViolations(exchange: GuardedExchange, options: OpenApiGuardOptions): Promise<void> {
  try {
    violations.push(...(await exchangeViolations(exchange, options)));
  } catch (error: unknown) {
    violations.push(`${exchange.label}: guard failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Checks every response of `app` against the document (status, required headers, media type, body, problem code) and,
 * for a 2xx, the request against the documented parameters and body. Violations are recorded, never thrown: a throw in
 * onSend would turn the response into a 500. Call before `ready()`, so the routes registered later inherit the hook.
 */
export function attachOpenApiGuard(app: FastifyInstance, options: OpenApiGuardOptions): void {
  for (const route of options.undocumentedRoutes) {
    assertUndocumented(options, route);
  }
  for (const route of options.testRoutes ?? []) {
    assertTestRoute(options, route);
  }
  const validator = createDocumentValidator(options.document);
  app.addHook('onSend', async (request, reply, payload) => {
    await recordViolations({ ...exchangeOf(validator, request, reply), body: bodyText(payload) }, options);
    return payload;
  });
  app.addHook('onClose', async () => {
    validator.close();
  });
}
