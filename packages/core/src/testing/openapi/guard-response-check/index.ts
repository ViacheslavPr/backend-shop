import type { FastifyReply } from 'fastify';
import type { OpenApiResponse } from '../../../platform/http/types.ts';
import { PROBLEM_CONTENT_TYPE } from '../../../platform/http/errors/problem/index.ts';
import type { GuardedExchange, GuardedOperation } from '../../types.ts';
import { isJsonObject } from '../../../platform/http/openapi/json-object/index.ts';
import { requestViolations } from '../guard-request-check/index.ts';
import { REQUEST_ID_HEADER } from '../../../platform/http/app/request-id/index.ts';

// The response half of the OpenAPI guard: one answer against its documented operation (status, headers, media type,
// body, problem code), or, when no route matched, against ProblemDetails. A 2xx also checks the request.

const CONTENT_TYPE_HEADER = 'content-type';
const PROBLEM_DETAILS_POINTER: readonly string[] = ['components', 'schemas', 'ProblemDetails'];
const STATUS_CLASS_SIZE = 100;
const SUCCESS_CLASS = 2;

/**
 * The headers a createHttpApp app has set when onSend runs that no operation documents: content-type, and
 * `connection: close` on a request whose body Fastify could not read (x-request-id is documented by withRequestId).
 * The rest (content-length, date, keep-alive) are written after onSend, so the guard never sees them.
 */
export const TRANSPORT_HEADERS: readonly string[] = ['connection', 'content-type'];

// Media-type parameters such as `; charset=utf-8` are not compared.
function mediaTypeOf(reply: FastifyReply): string {
  const contentType = reply.getHeader('content-type');
  return typeof contentType === 'string' ? (contentType.split(';')[0] ?? '').trim() : '';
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
export function allowedHeaders(response: OpenApiResponse): readonly string[] {
  const transport =
    response.content === undefined
      ? TRANSPORT_HEADERS.filter((name) => name !== CONTENT_TYPE_HEADER)
      : TRANSPORT_HEADERS;
  return [...transport, ...Object.keys(response.headers ?? {})];
}

async function headerViolations(
  exchange: GuardedExchange,
  responsePointer: readonly string[],
  response: OpenApiResponse,
): Promise<readonly string[]> {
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
export function codeViolations(
  label: string,
  examples: Readonly<Record<string, unknown>> | undefined,
  body: unknown,
): readonly string[] {
  const code = isJsonObject(body) ? body.code : undefined;
  if (examples === undefined || Object.keys(examples).length === 0) {
    return [];
  }
  if (typeof code !== 'string') {
    return [`${label}: problem without code (documented: ${Object.keys(examples).join(', ')})`];
  }
  if (Object.hasOwn(examples, code)) {
    return [];
  }
  return [`${label}: code ${code} is not documented for this status`];
}

async function contentViolations(
  exchange: GuardedExchange,
  mediaPointer: readonly string[],
  examples: Readonly<Record<string, unknown>> | undefined,
): Promise<readonly string[]> {
  const parsed = parseJson(exchange.body);
  if (!parsed.isJson) {
    return [`${exchange.label}: body is not JSON`];
  }
  const isValid = await exchange.validator.isValid([...mediaPointer, 'schema'], parsed.value);
  // Only problem examples are keyed by code; a success response may name its examples freely.
  const codes =
    mediaTypeOf(exchange.reply) === PROBLEM_CONTENT_TYPE ? codeViolations(exchange.label, examples, parsed.value) : [];
  return [...(isValid ? [] : [`${exchange.label}: body does not match the document`]), ...codes];
}

async function bodyViolations(
  exchange: GuardedExchange,
  responsePointer: readonly string[],
  response: OpenApiResponse,
): Promise<readonly string[]> {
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
  return exchange.request.method === 'HEAD'
    ? []
    : contentViolations(exchange, [...responsePointer, 'content', mediaType], media.examples);
}

export async function operationViolations(
  exchange: GuardedExchange,
  target: GuardedOperation,
): Promise<readonly string[]> {
  const status = String(exchange.reply.statusCode);
  const response = target.operation.responses[status];
  if (response === undefined) {
    return [
      `${exchange.label}: status ${status} is not documented for ${exchange.request.method === 'HEAD' ? 'GET' : exchange.request.method} ${target.pointer[1] ?? ''}`,
    ];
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
export async function unroutedViolations(exchange: GuardedExchange): Promise<readonly string[]> {
  const mediaType = mediaTypeOf(exchange.reply);
  const mediaViolations =
    mediaType === PROBLEM_CONTENT_TYPE
      ? []
      : [`${exchange.label}: content-type ${mediaType} is not documented (${PROBLEM_CONTENT_TYPE})`];
  const parsed = parseJson(exchange.body);
  const isValid = parsed.isJson && (await exchange.validator.isValid(PROBLEM_DETAILS_POINTER, parsed.value));
  return [
    ...mediaViolations,
    ...(isValid ? [] : [`${exchange.label}: body does not match the document`]),
    ...undocumentedHeaderViolations(exchange, [...TRANSPORT_HEADERS, REQUEST_ID_HEADER]),
  ];
}
