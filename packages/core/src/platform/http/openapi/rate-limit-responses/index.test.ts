import { describe, expect, it } from 'vitest';
import { ProblemDetails } from '@orders/contracts';
import {
  PROBLEM_CODE,
  RETRY_AFTER_RESPONSE_HEADER,
  buildOpenApiDocument,
  problemResponses,
  withRateLimit,
} from '../../../../http.ts';
import type { OperationSpec } from '../../../../http.ts';
import { openApiProblems } from '../../../../testing/openapi/openapi-problems/index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../errors/problem/index.ts';
import { RATE_LIMITED_RESPONSE_HEADERS, RATE_LIMIT_RESPONSE_HEADERS } from './index.ts';

function operation(overrides: Partial<OperationSpec>): OperationSpec {
  return {
    method: 'POST',
    path: '/things',
    operationId: 'createThing',
    tags: [],
    summary: 'Create',
    responses: { 201: { description: 'Created' }, 204: { description: 'Nothing' } },
    ...overrides,
  };
}

describe('withRateLimit', () => {
  it('adds the 429 RATE_LIMITED problem response with Retry-After and x-ratelimit-* required', () => {
    const limited = withRateLimit(operation({}));

    expect(limited.responses[429]).toStrictEqual(
      problemResponses({ 429: [PROBLEM_CODE.rateLimited] }, { 429: RATE_LIMITED_RESPONSE_HEADERS })[429],
    );
    expect(limited.responses[429]?.description).toBe('Too Many Requests: RATE_LIMITED');
    expect(limited.responses[429]?.contentType).toBe(PROBLEM_CONTENT_TYPE);
    expect(limited.responses[429]?.schema).toBe(ProblemDetails);
    expect(
      Object.entries(limited.responses[429]?.headers ?? {}).map(([name, header]) => [name, header.required]),
    ).toEqual([
      ['Retry-After', true],
      ['X-RateLimit-Limit', true],
      ['X-RateLimit-Remaining', true],
      ['X-RateLimit-Reset', true],
    ]);
  });

  it('adds the optional x-ratelimit-* headers to every other response, next to the headers it already had', () => {
    const limited = withRateLimit(
      operation({
        responses: {
          201: { description: 'Created', headers: RETRY_AFTER_RESPONSE_HEADER },
          204: { description: 'Nothing' },
        },
      }),
    );

    expect(limited.responses[201]).toStrictEqual({
      description: 'Created',
      headers: { ...RETRY_AFTER_RESPONSE_HEADER, ...RATE_LIMIT_RESPONSE_HEADERS },
    });
    expect(limited.responses[204]).toStrictEqual({ description: 'Nothing', headers: RATE_LIMIT_RESPONSE_HEADERS });
    expect(Object.entries(RATE_LIMIT_RESPONSE_HEADERS).map(([name, header]) => [name, header.required])).toEqual([
      ['X-RateLimit-Limit', false],
      ['X-RateLimit-Remaining', false],
      ['X-RateLimit-Reset', false],
    ]);
  });

  it('leaves every other field of the operation as it was', () => {
    const original = operation({ description: 'Keeps me', security: [] });

    const { responses: _responses, ...rest } = withRateLimit(original);

    expect(rest).toStrictEqual({
      method: 'POST',
      path: '/things',
      operationId: 'createThing',
      tags: [],
      summary: 'Create',
      description: 'Keeps me',
      security: [],
    });
  });

  it('refuses an operation that already documents a 429', () => {
    expect(() =>
      withRateLimit(operation({ responses: { 201: { description: 'Created' }, 429: { description: 'Slow down' } } })),
    ).toThrow(new Error('createThing already documents response 429'));
  });

  it('builds a valid OpenAPI document', async () => {
    const document = buildOpenApiDocument({ title: 'Limited', version: '0.0.0' }, [withRateLimit(operation({}))]);

    expect(await openApiProblems(document)).toEqual([]);
  });
});

describe('the x-ratelimit-* and Retry-After header values', () => {
  const schemas = Object.values(RATE_LIMITED_RESPONSE_HEADERS).map((header) => header.schema);

  it.each(['0', '1', '60', '100000'])('accept %j: whole seconds or requests, as the plugin writes them', (value) => {
    expect(schemas.map((schema) => schema.safeParse(value).success)).toEqual(schemas.map(() => true));
  });

  it.each(['', '-1', '1.5', 'soon', ' 1'])('refuse %j, which the server never sends', (value) => {
    expect(schemas.map((schema) => schema.safeParse(value).success)).toEqual(schemas.map(() => false));
  });
});
