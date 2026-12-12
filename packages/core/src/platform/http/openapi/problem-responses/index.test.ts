import { describe, expect, it } from 'vitest';
import { ProblemDetails } from '@orders/contracts';
import { problemResponses } from '../../../../http.ts';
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
        examples: { VALIDATION_FAILED: example(400, 'Bad Request', 'VALIDATION_FAILED'), INVALID_CURSOR: example(400, 'Bad Request', 'INVALID_CURSOR') },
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

    const values = Object.values(responses).flatMap((response) => Object.values(response.examples ?? {}).map((entry) => entry.value));
    expect(values.map((value) => ProblemDetails.parse(value))).toStrictEqual([
      example(401, 'Unauthorized', 'INVALID_CREDENTIALS').value,
      example(404, 'Not Found', 'NOT_FOUND').value,
      example(422, 'Unprocessable Entity', 'UNKNOWN_PRODUCTS').value,
    ]);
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
    const responses = problemResponses({ [status]: ['SOME_CODE'] });

    expect(responses).toStrictEqual({
      [status]: { description: `${title}: SOME_CODE`, contentType: PROBLEM_CONTENT_TYPE, schema: ProblemDetails, examples: { SOME_CODE: example(status, title, 'SOME_CODE') } },
    });
  });

  it.each([[399], [600], [200], [0]])('rejects status %i outside 400-599', (status) => {
    expect(() => problemResponses({ [status]: ['SOME_CODE'] })).toThrow(new Error(`Problem status ${String(status)} is outside 400-599`));
  });

  it('rejects a status with no codes, because every problem we send carries one', () => {
    expect(() => problemResponses({ 500: [] })).toThrow(new Error('Problem status 500 has no error codes'));
  });

  it('rejects the same code twice under one status', () => {
    expect(() => problemResponses({ 409: ['EMAIL_TAKEN', 'EMAIL_TAKEN'] })).toThrow(new Error('Problem status 409 lists code "EMAIL_TAKEN" twice'));
  });
});
