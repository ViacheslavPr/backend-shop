import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TOKEN_TYPE_BEARER, ProblemDetails } from '@orders/contracts';
import {
  JSON_BODY_PROBLEMS,
  PATH_PARAMETER_PROBLEMS,
  RETRY_AFTER_RESPONSE_HEADER,
  combineProblemCodes,
  serverProblemResponses,
  problemResponses,
} from '../../../../http.ts';
import type { ProblemCodesByStatus } from '../../../../http.ts';
import { EXAMPLE_REQUEST_ID } from './index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../errors/problem/index.ts';

function example(status: number, title: string, code: string): { readonly value: ProblemDetails } {
  return { value: { type: 'about:blank', title, status, code, requestId: EXAMPLE_REQUEST_ID } };
}

describe('problemResponses', () => {
  it('builds one problem+json response per status, naming its codes and giving one example per code', () => {
    const responses = problemResponses({ 400: ['VALIDATION_FAILED', 'INVALID_CURSOR'], 500: ['INTERNAL'] });

    expect(responses).toStrictEqual({
      400: {
        description: 'Bad Request: VALIDATION_FAILED, INVALID_CURSOR',
        contentType: PROBLEM_CONTENT_TYPE,
        schema: ProblemDetails,
        examples: {
          VALIDATION_FAILED: example(400, 'Bad Request', 'VALIDATION_FAILED'),
          INVALID_CURSOR: example(400, 'Bad Request', 'INVALID_CURSOR'),
        },
      },
      500: {
        description: 'Internal Server Error: INTERNAL',
        contentType: PROBLEM_CONTENT_TYPE,
        schema: ProblemDetails,
        examples: { INTERNAL: example(500, 'Internal Server Error', 'INTERNAL') },
      },
    });
  });

  it('uses the ProblemDetails instance from @orders/contracts itself', () => {
    const responses = problemResponses({ 409: ['IDEMPOTENCY_CONFLICT'] });

    expect(responses[409]?.schema).toBe(ProblemDetails);
  });

  it('gives examples that ProblemDetails accepts unchanged', () => {
    const responses = problemResponses({ 401: ['INVALID_CREDENTIALS'], 404: ['NOT_FOUND'], 422: ['UNKNOWN_PRODUCTS'] });

    const values = Object.values(responses).flatMap((response) =>
      Object.values(response.examples ?? {}).map((entry) => entry.value),
    );
    expect(values.map((value) => ProblemDetails.parse(value))).toStrictEqual([
      example(401, 'Unauthorized', 'INVALID_CREDENTIALS').value,
      example(404, 'Not Found', 'NOT_FOUND').value,
      example(422, 'Unprocessable Entity', 'UNKNOWN_PRODUCTS').value,
    ]);
  });

  it('adds the given headers to their status only', () => {
    const retryAfter = { 'Retry-After': { description: 'Seconds to wait', required: true, schema: z.literal('1') } };

    const responses = problemResponses({ 500: ['INTERNAL'], 503: ['SERVICE_UNAVAILABLE'] }, { 503: retryAfter });

    expect(responses).toStrictEqual({
      500: {
        description: 'Internal Server Error: INTERNAL',
        contentType: PROBLEM_CONTENT_TYPE,
        schema: ProblemDetails,
        examples: { INTERNAL: example(500, 'Internal Server Error', 'INTERNAL') },
      },
      503: {
        description: 'Service Unavailable: SERVICE_UNAVAILABLE',
        contentType: PROBLEM_CONTENT_TYPE,
        schema: ProblemDetails,
        headers: retryAfter,
        examples: { SERVICE_UNAVAILABLE: example(503, 'Service Unavailable', 'SERVICE_UNAVAILABLE') },
      },
    });
  });

  it('rejects headers for a status that has no codes, so none are silently dropped', () => {
    expect(() => problemResponses({ 500: ['INTERNAL'] }, { 503: {} })).toThrow(
      new Error('Problem headers given for status 503, which lists no codes'),
    );
  });

  it('returns no responses for no statuses', () => {
    expect(problemResponses({})).toStrictEqual({});
  });
});

describe('problemResponses: status and code boundaries', () => {
  it.each([
    [400, 'Bad Request'],
    [511, 'Network Authentication Required'],
    [599, 'Unknown Status'],
  ])('accepts status %i with title %s', (status, title) => {
    const responses = problemResponses({ [status]: ['CONCURRENT_MODIFICATION'] });

    expect(responses).toStrictEqual({
      [status]: {
        description: `${title}: CONCURRENT_MODIFICATION`,
        contentType: PROBLEM_CONTENT_TYPE,
        schema: ProblemDetails,
        examples: { CONCURRENT_MODIFICATION: example(status, title, 'CONCURRENT_MODIFICATION') },
      },
    });
  });

  it('takes only the codes of PROBLEM_CODE: a typo fails tsc', () => {
    // @ts-expect-error 'NOT_FOUNDD' is not a ProblemCode
    const typo: ProblemCodesByStatus = { 404: ['NOT_FOUNDD'] };

    expect(typo[404]).toEqual(['NOT_FOUNDD']);
  });

  it.each([[399], [600], [200], [0]])('rejects status %i outside 400-599', (status) => {
    expect(() => problemResponses({ [status]: ['CONCURRENT_MODIFICATION'] })).toThrow(
      new Error(`Problem status ${String(status)} is outside 400-599`),
    );
  });

  it('rejects a status with no codes, because every problem we send carries one', () => {
    expect(() => problemResponses({ 500: [] })).toThrow(new Error('Problem status 500 has no error codes'));
  });

  it('rejects the same code twice under one status', () => {
    expect(() => problemResponses({ 409: ['EMAIL_TAKEN', 'EMAIL_TAKEN'] })).toThrow(
      new Error('Problem status 409 lists code "EMAIL_TAKEN" twice'),
    );
  });
});

describe('serverProblemResponses', () => {
  it.each([
    [500, { 500: ['INTERNAL'] }],
    [503, { 503: ['SERVICE_UNAVAILABLE'] }],
  ] as const)('refuses codes the caller gives for status %i, which it sets itself', (status, codes) => {
    expect(() => serverProblemResponses(codes)).toThrow(
      new Error(`Problem codes given for status ${String(status)}, which serverProblemResponses sets itself`),
    );
  });

  it.each([500, 503])('refuses headers the caller gives for status %i, which it sets itself', (status) => {
    expect(() => serverProblemResponses({ 404: ['NOT_FOUND'] }, { [status]: RETRY_AFTER_RESPONSE_HEADER })).toThrow(
      new Error(`Problem headers given for status ${String(status)}, which serverProblemResponses sets itself`),
    );
  });

  it('adds 500 INTERNAL and 503 SERVICE_UNAVAILABLE with its Retry-After to the given problems', () => {
    expect(serverProblemResponses({ 404: ['NOT_FOUND'] })).toStrictEqual(
      problemResponses(
        { 404: ['NOT_FOUND'], 500: ['INTERNAL'], 503: ['SERVICE_UNAVAILABLE'] },
        { 503: RETRY_AFTER_RESPONSE_HEADER },
      ),
    );
  });

  it('keeps the headers given for the other statuses', () => {
    const challenge = {
      'WWW-Authenticate': { description: 'challenge', required: true, schema: z.literal(TOKEN_TYPE_BEARER) },
    };

    expect(serverProblemResponses({ 401: ['UNAUTHORIZED'] }, { 401: challenge })[401]?.headers).toBe(challenge);
  });
});

describe('problem code sets', () => {
  it('JSON_BODY_PROBLEMS names what a JSON body fails with before the handler: schema or malformed JSON, size, media type', () => {
    expect(JSON_BODY_PROBLEMS).toStrictEqual({
      400: ['VALIDATION_FAILED', 'BAD_REQUEST'],
      413: ['PAYLOAD_TOO_LARGE'],
      415: ['UNSUPPORTED_MEDIA_TYPE'],
    });
  });

  it('PATH_PARAMETER_PROBLEMS names what a path with parameters fails with: schema, undecodable URL, parameter too long', () => {
    expect(PATH_PARAMETER_PROBLEMS).toStrictEqual({ 400: ['VALIDATION_FAILED', 'BAD_REQUEST'], 414: ['URI_TOO_LONG'] });
  });

  it('combineProblemCodes joins the codes per status, each code once, in first-seen order', () => {
    expect(
      combineProblemCodes(PATH_PARAMETER_PROBLEMS, JSON_BODY_PROBLEMS, { 400: ['INVALID_CURSOR'], 404: ['NOT_FOUND'] }),
    ).toStrictEqual({
      400: ['VALIDATION_FAILED', 'BAD_REQUEST', 'INVALID_CURSOR'],
      404: ['NOT_FOUND'],
      413: ['PAYLOAD_TOO_LARGE'],
      414: ['URI_TOO_LONG'],
      415: ['UNSUPPORTED_MEDIA_TYPE'],
    });
  });

  it('combineProblemCodes of nothing is no problem', () => {
    expect(combineProblemCodes()).toStrictEqual({});
  });
});
