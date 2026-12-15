import { z } from 'zod';
import type { OperationSpec, ResponseHeaderSpec, ResponseSpec } from '../../types.ts';
import { PROBLEM_CODE } from '../../errors/problem-code/index.ts';
import { TOO_MANY_REQUESTS } from '../../request/status/index.ts';
import { problemResponses } from '../problem-responses/index.ts';

// @fastify/rate-limit writes whole numbers: requests, or seconds rounded up.
const WholeNumber = z.string().regex(/^\d+$/);

function header(description: string, required: boolean): ResponseHeaderSpec {
  return { description, required, schema: WholeNumber };
}

function limitHeaders(required: boolean): Readonly<Record<string, ResponseHeaderSpec>> {
  return {
    'X-RateLimit-Limit': header('Requests allowed per window to this client in the bucket of the operation.', required),
    'X-RateLimit-Remaining': header('Requests left in the current window.', required),
    'X-RateLimit-Reset': header('Seconds until the window ends.', required),
  };
}

/**
 * On every response of a limited operation whose request was counted. Not required: a request the server answers
 * before its hooks run (a URL it cannot decode, a parameter over the length limit) is never counted.
 */
export const RATE_LIMIT_RESPONSE_HEADERS: Readonly<Record<string, ResponseHeaderSpec>> = limitHeaders(false);

/** On every 429 RATE_LIMITED. */
export const RATE_LIMITED_RESPONSE_HEADERS: Readonly<Record<string, ResponseHeaderSpec>> = {
  'Retry-After': header('Seconds until the window ends and the client may send again.', true),
  ...limitHeaders(true),
};

function withLimitHeaders(response: ResponseSpec): ResponseSpec {
  return { ...response, headers: { ...response.headers, ...RATE_LIMIT_RESPONSE_HEADERS } };
}

/**
 * The operation as the rate limiter answers it: x-ratelimit-* on every response, and 429 RATE_LIMITED with
 * Retry-After once the client is over its limit. Refuses an operation that documents a 429 itself.
 */
export function withRateLimit(operation: OperationSpec): OperationSpec {
  if (TOO_MANY_REQUESTS in operation.responses) {
    throw new Error(`${operation.operationId} already documents response ${String(TOO_MANY_REQUESTS)}`);
  }
  const responses = Object.fromEntries(
    Object.entries(operation.responses).map(([status, response]) => [status, withLimitHeaders(response)]),
  );
  return {
    ...operation,
    responses: {
      ...responses,
      ...problemResponses(
        { [TOO_MANY_REQUESTS]: [PROBLEM_CODE.rateLimited] },
        { [TOO_MANY_REQUESTS]: RATE_LIMITED_RESPONSE_HEADERS },
      ),
    },
  };
}
