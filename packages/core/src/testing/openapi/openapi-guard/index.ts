import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { OpenApiMethodKey, OpenApiResponse } from '../../../platform/http/types.ts';
import { PROBLEM_CONTENT_TYPE } from '../../../platform/http/errors/problem/index.ts';
import type { DocumentValidator, GuardedExchange, GuardedOperation, OpenApiGuardOptions } from '../../types.ts';
import { isJsonObject } from '../../../platform/http/openapi/json-object/index.ts';
import { createDocumentValidator } from '../document-validator/index.ts';
import { requestViolations } from '../guard-request-check/index.ts';
import { REQUEST_ID_HEADER } from '../../../platform/http/app/request-id/index.ts';

const CONTENT_TYPE_HEADER = 'content-type';
const PROBLEM_DETAILS_POINTER: readonly string[] = ['components', 'schemas', 'ProblemDetails'];
const FASTIFY_PARAMETER = /:([A-Za-z0-9_]+)/g;
const STATUS_CLASS_SIZE = 100;
const SUCCESS_CLASS = 2;
// Fastify answers HEAD with the GET route, so HEAD is checked against the GET operation.
const METHOD_KEYS: Readonly<Record<string, OpenApiMethodKey>> = { GET: 'get', HEAD: 'get', POST: 'post', PUT: 'put', PATCH: 'patch', DELETE: 'delete' };

const violations: string[] = [];

/** Routes a test registers itself live under this prefix, so a test route can never hide a real one. */
export const TEST_ROUTE_PREFIX = '/__test';

/**
 * The headers a createHttpApp app has set when onSend runs that no operation documents: content-type, and
 * `connection: close` on a request whose body Fastify could not read (x-request-id is documented by withRequestId).
 * The rest (content-length, date, keep-alive) are written after onSend, so the guard never sees them.
 */
export const TRANSPORT_HEADERS: readonly string[] = ['connection', 'content-type'];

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

// Media-type parameters such as `; charset=utf-8` are not compared.
function mediaTypeOf(reply: FastifyReply): string {
  const contentType = reply.getHeader('content-type');
  return typeof contentType === 'string' ? (contentType.split(';')[0] ?? '').trim() : '';
}

function bodyText(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  return Buffer.isBuffer(payload) ? payload.toString('utf8') : '';
}

function parseJson(text: string): { readonly isJson: boolean; readonly value: unknown } {
  try {
    const value: unknown = JSON.parse(text);
    return { isJson: true, value };
  } catch {
    return { isJson: false, value: undefined };
  }
}

function undocumentedHeaderViolations(exchange: GuardedExchange, allowed: readonly string[]): readonly string[] {
  const documented = new Set(allowed.map((name) => name.toLowerCase()));
  return Object.keys(exchange.reply.getHeaders())
    .filter((name) => !documented.has(name.toLowerCase()))
    .map((name) => `${exchange.label}: header ${name} is not documented`);
}

// A response without content has no media type to announce: content-type is allowed only beside a documented body.
function allowedHeaders(response: OpenApiResponse): readonly string[] {
  const transport = response.content === undefined ? TRANSPORT_HEADERS.filter((name) => name !== CONTENT_TYPE_HEADER) : TRANSPORT_HEADERS;
  return [...transport, ...Object.keys(response.headers ?? {})];
}

async function headerViolations(exchange: GuardedExchange, responsePointer: readonly string[], response: OpenApiResponse): Promise<readonly string[]> {
  const checks = Object.entries(response.headers ?? {}).map(async ([name, header]) => {
    const value = exchange.reply.getHeader(name.toLowerCase());
    if (value === undefined) {
      return header.required === true ? [`${exchange.label}: required header ${name} is missing`] : [];
    }
    const isValid = await exchange.validator.isValid([...responsePointer, 'headers', name, 'schema'], String(value));
    return isValid ? [] : [`${exchange.label}: header ${name} does not match the document`];
  });
  return [...(await Promise.all(checks)).flat(), ...undocumentedHeaderViolations(exchange, allowedHeaders(response))];
}

// Problem examples are keyed by code: a code without an example is a code the document does not list.
function codeViolations(exchange: GuardedExchange, examples: Readonly<Record<string, unknown>> | undefined, body: unknown): readonly string[] {
  const code = isJsonObject(body) ? body.code : undefined;
  if (examples === undefined || Object.keys(examples).length === 0) {
    return [];
  }
  if (typeof code !== 'string') {
    return [`${exchange.label}: problem without code (documented: ${Object.keys(examples).join(', ')})`];
  }
  if (Object.hasOwn(examples, code)) {
    return [];
  }
  return [`${exchange.label}: code ${code} is not documented for this status`];
}

async function contentViolations(exchange: GuardedExchange, mediaPointer: readonly string[], examples: Readonly<Record<string, unknown>> | undefined): Promise<readonly string[]> {
  const parsed = parseJson(exchange.body);
  if (!parsed.isJson) {
    return [`${exchange.label}: body is not JSON`];
  }
  const isValid = await exchange.validator.isValid([...mediaPointer, 'schema'], parsed.value);
  // Only problem examples are keyed by code; a success response may name its examples freely.
  const codes = mediaTypeOf(exchange.reply) === PROBLEM_CONTENT_TYPE ? codeViolations(exchange, examples, parsed.value) : [];
  return [...(isValid ? [] : [`${exchange.label}: body does not match the document`]), ...codes];
}

async function bodyViolations(exchange: GuardedExchange, responsePointer: readonly string[], response: OpenApiResponse): Promise<readonly string[]> {
  const { content } = response;
  if (content === undefined) {
    return exchange.body === '' ? [] : [`${exchange.label}: body where the document has none`];
  }
  const mediaType = mediaTypeOf(exchange.reply);
  const media = content[mediaType];
  if (media === undefined) {
    return [`${exchange.label}: content-type ${mediaType} is not documented (${Object.keys(content).join(', ')})`];
  }
  // A HEAD answer carries the headers of GET and no body.
  return exchange.request.method === 'HEAD' ? [] : contentViolations(exchange, [...responsePointer, 'content', mediaType], media.examples);
}

async function operationViolations(exchange: GuardedExchange, target: GuardedOperation): Promise<readonly string[]> {
  const status = String(exchange.reply.statusCode);
  const response = target.operation.responses[status];
  if (response === undefined) {
    return [`${exchange.label}: status ${status} is not documented for ${exchange.request.method === 'HEAD' ? 'GET' : exchange.request.method} ${target.pointer[1] ?? ''}`];
  }
  const responsePointer = [...target.pointer, 'responses', status];
  const isSuccess = Math.floor(exchange.reply.statusCode / STATUS_CLASS_SIZE) === SUCCESS_CLASS;
  return [
    ...(await headerViolations(exchange, responsePointer, response)),
    ...(await bodyViolations(exchange, responsePointer, response)),
    ...(isSuccess ? await requestViolations(exchange, target) : []),
  ];
}

// No route matched (404, framework errors): whatever was sent must be a ProblemDetails.
async function unroutedViolations(exchange: GuardedExchange): Promise<readonly string[]> {
  const mediaType = mediaTypeOf(exchange.reply);
  const mediaViolations = mediaType === PROBLEM_CONTENT_TYPE ? [] : [`${exchange.label}: content-type ${mediaType} is not documented (${PROBLEM_CONTENT_TYPE})`];
  const parsed = parseJson(exchange.body);
  const isValid = parsed.isJson && (await exchange.validator.isValid(PROBLEM_DETAILS_POINTER, parsed.value));
  return [
    ...mediaViolations,
    ...(isValid ? [] : [`${exchange.label}: body does not match the document`]),
    ...undocumentedHeaderViolations(exchange, [...TRANSPORT_HEADERS, REQUEST_ID_HEADER]),
  ];
}

function documentedOperation(options: OpenApiGuardOptions, method: string, routeUrl: string): GuardedOperation | undefined {
  const path = toOpenApiPath(routeUrl);
  const methodKey = METHOD_KEYS[method];
  const operation = methodKey === undefined ? undefined : options.document.paths[path]?.[methodKey];
  return operation === undefined || methodKey === undefined ? undefined : { operation, pointer: ['paths', path, methodKey] };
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
  return target === undefined ? [`${exchange.label}: route ${method} ${routeUrl} is not in the document`] : operationViolations(exchange, target);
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

function exchangeOf(validator: DocumentValidator, request: FastifyRequest, reply: FastifyReply): Omit<GuardedExchange, 'body'> {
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
