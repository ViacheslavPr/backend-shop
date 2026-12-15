import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  DEFAULT_PAGE_LIMIT,
  IDEMPOTENCY_KEY_PATTERN,
  IdempotencyKeyHeader,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  OrderStatus,
} from '@orders/contracts';
import { buildOpenApiDocument } from '@orders/core/http';
import { PAGE_CURSOR_JSON, PAGE_LIMIT_JSON } from '@orders/core/testing';
import { OptionalIdempotencyKeyHeader, StatusPageQuery } from './index.ts';

function failurePaths(schema: z.ZodType, value: unknown): readonly (readonly PropertyKey[])[] | undefined {
  return schema.safeParse(value).error?.issues.map((issue) => issue.path);
}

describe('StatusPageQuery', () => {
  it.each(OrderStatus.options)('accepts status %s with the default page size', (status) => {
    expect(StatusPageQuery.parse({ status })).toEqual({ status, limit: DEFAULT_PAGE_LIMIT });
  });

  it.each([
    ['missing', {}],
    ['lower case', { status: 'created' }],
    ['unknown', { status: 'PAID' }],
  ])('rejects a status that is %s on the status path', (_case, query) => {
    expect(StatusPageQuery.safeParse(query).error?.issues.map((issue) => issue.path)).toEqual([['status']]);
  });
});

describe('StatusPageQuery in an OpenAPI document', () => {
  it('is the page parameters of StrictPageQuery plus a required status that points at the OrderStatus component', () => {
    const document = buildOpenApiDocument({ title: 'Query', version: '0.0.0' }, [
      {
        method: 'GET',
        path: '/orders',
        operationId: 'listOrdersByStatus',
        tags: [],
        summary: 'List',
        query: StatusPageQuery,
        responses: { 200: { description: 'OK' } },
      },
    ]);

    expect(document.paths['/orders']?.get?.parameters).toStrictEqual([
      { name: 'limit', in: 'query', required: false, schema: PAGE_LIMIT_JSON },
      { name: 'cursor', in: 'query', required: false, schema: PAGE_CURSOR_JSON },
      { name: 'status', in: 'query', required: true, schema: { $ref: '#/components/schemas/OrderStatus' } },
    ]);
    expect(document.components.schemas).toStrictEqual({
      OrderStatus: {
        type: 'string',
        enum: OrderStatus.options,
        description: OrderStatus.meta()?.description,
        examples: OrderStatus.meta()?.examples,
      },
    });
  });
});

describe('OptionalIdempotencyKeyHeader (POST /products)', () => {
  it('accepts a request without the header: back-office clients that never send it keep working', () => {
    expect(OptionalIdempotencyKeyHeader.parse({})).toEqual({});
  });

  it.each([
    ['1 character (the lower bound)', 'k'],
    ['200 characters (the upper bound)', 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH)],
  ])('accepts a key of %s', (_name, key) => {
    expect(OptionalIdempotencyKeyHeader.parse({ 'idempotency-key': key })).toEqual({ 'idempotency-key': key });
  });

  it.each([
    ['empty', ''],
    ['201 characters', 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1)],
    ['inner space', 'a b'],
  ])('rejects a key that is %s, by the same rules as the required header', (_name, key) => {
    expect(failurePaths(OptionalIdempotencyKeyHeader, { 'idempotency-key': key })).toEqual([['idempotency-key']]);
    expect(failurePaths(IdempotencyKeyHeader, { 'idempotency-key': key })).toEqual([['idempotency-key']]);
  });
});

describe('IdempotencyKeyHeader in an OpenAPI document', () => {
  // contracts cannot import core's document builder, so the header's rendering is pinned here, for both forms.
  const keySchema = {
    type: 'string',
    minLength: 1,
    maxLength: MAX_IDEMPOTENCY_KEY_LENGTH,
    pattern: IDEMPOTENCY_KEY_PATTERN.source,
    description: IdempotencyKeyHeader.shape['idempotency-key'].meta()?.description,
    examples: IdempotencyKeyHeader.shape['idempotency-key'].meta()?.examples,
  };

  it.each([
    ['required (POST /orders)', IdempotencyKeyHeader, true],
    ['optional (POST /products, OptionalIdempotencyKeyHeader)', OptionalIdempotencyKeyHeader, false],
  ] as const)(
    'is one %s header parameter stating the length and pattern its pipe hides from the input JSON',
    (_name, headers, required) => {
      const document = buildOpenApiDocument({ title: 'Header', version: '0.0.0' }, [
        {
          method: 'POST',
          path: '/things',
          operationId: 'createThing',
          tags: [],
          summary: 'Create',
          headers,
          responses: { 201: { description: 'Created' } },
        },
      ]);

      expect(document.paths['/things']?.post?.parameters).toStrictEqual([
        { name: 'idempotency-key', in: 'header', required, schema: keySchema },
      ]);
    },
  );
});
