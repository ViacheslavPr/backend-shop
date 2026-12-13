import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { IDEMPOTENCY_KEY_PATTERN, IdempotencyKey, MAX_IDEMPOTENCY_KEY_LENGTH } from '@orders/contracts';
import { buildOpenApiDocument } from '@orders/core/http';
import { IdempotencyKeyHeader } from './index.ts';

function failurePaths(schema: z.ZodType, value: unknown): readonly (readonly PropertyKey[])[] | undefined {
  return schema.safeParse(value).error?.issues.map((issue) => issue.path);
}

describe('IdempotencyKeyHeader', () => {
  it.each([
    ['1 character', 'k'],
    ['200 characters', 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH)],
    ['uuid', '3f2b8c1e-0d4a-4c8e-9b1a-5e6f7a8b9c0d'],
  ])('accepts a key of %s', (_name, key) => {
    expect(IdempotencyKeyHeader.parse({ 'idempotency-key': key })).toEqual({ 'idempotency-key': key });
  });

  it.each([
    ['empty', ''],
    ['201 characters', 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1)],
    ['inner space', 'a b'],
    ['joined duplicate header', 'a, b'],
    // Non-ASCII on purpose: the key allows printable ASCII only.
    ['non-ASCII', 'ключ'],
    ['array', ['a', 'b']],
  ])('rejects a key that is %s with an issue on the idempotency-key path', (_name, key) => {
    expect(failurePaths(IdempotencyKeyHeader, { 'idempotency-key': key })).toEqual([['idempotency-key']]);
  });

  it('rejects a missing header with an issue on the idempotency-key path', () => {
    expect(failurePaths(IdempotencyKeyHeader, {})).toEqual([['idempotency-key']]);
  });

  it('agrees with the contracts IdempotencyKey on the accepted value', () => {
    const key = 'order-2026-12-09';

    expect(IdempotencyKeyHeader.parse({ 'idempotency-key': key })['idempotency-key']).toBe(IdempotencyKey.parse(key));
  });
});

describe('IdempotencyKeyHeader validation issues', () => {
  it('do not echo the input', () => {
    const secret = 'SECRET-xyz';

    const result = IdempotencyKeyHeader.safeParse({ 'idempotency-key': `${secret} with space` });

    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain(secret);
  });
});

describe('IdempotencyKeyHeader in an OpenAPI document', () => {
  it('is one required header parameter stating the length and pattern its pipe hides from the input JSON', () => {
    const document = buildOpenApiDocument({ title: 'Header', version: '0.0.0' }, [
      { method: 'POST', path: '/orders', operationId: 'createOrder', tags: [], summary: 'Create', headers: IdempotencyKeyHeader, responses: { 201: { description: 'Created' } } },
    ]);

    expect(document.paths['/orders']?.post?.parameters).toStrictEqual([
      {
        name: 'idempotency-key',
        in: 'header',
        required: true,
        schema: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_IDEMPOTENCY_KEY_LENGTH,
          pattern: IDEMPOTENCY_KEY_PATTERN.source,
          description: IdempotencyKeyHeader.shape['idempotency-key'].meta()?.description,
          examples: IdempotencyKeyHeader.shape['idempotency-key'].meta()?.examples,
        },
      },
    ]);
  });
});
