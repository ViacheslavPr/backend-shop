import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { IdempotencyKey, MAX_IDEMPOTENCY_KEY_LENGTH } from '../pagination/index.ts';
import { API_KEY_HEADER, IdempotencyKeyHeader } from './index.ts';

/** Non-ASCII on purpose (`\u` escapes keep this file free of literal Cyrillic): the key allows printable ASCII only. */
const NON_ASCII_KEY = '\u043a\u043b\u044e\u0447';

function failurePaths(schema: z.ZodType, value: unknown): readonly (readonly PropertyKey[])[] | undefined {
  return schema.safeParse(value).error?.issues.map((issue) => issue.path);
}

describe('API_KEY_HEADER', () => {
  it('is the lower-case header name node delivers', () => {
    expect(API_KEY_HEADER).toBe('x-api-key');
  });
});

describe('IdempotencyKeyHeader', () => {
  it.each([
    ['1 character (the lower bound)', 'k'],
    ['200 characters (the upper bound)', 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH)],
    ['uuid', '3f2b8c1e-0d4a-4c8e-9b1a-5e6f7a8b9c0d'],
  ])('accepts a key of %s', (_name, key) => {
    expect(IdempotencyKeyHeader.parse({ 'idempotency-key': key })).toEqual({ 'idempotency-key': key });
  });

  it.each([
    ['empty', ''],
    ['201 characters', 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1)],
    ['inner space', 'a b'],
    ['joined duplicate header', 'a, b'],
    ['non-ASCII', NON_ASCII_KEY],
    ['array', ['a', 'b']],
  ])('rejects a key that is %s with exactly one issue on the idempotency-key path', (_name, key) => {
    expect(failurePaths(IdempotencyKeyHeader, { 'idempotency-key': key })).toEqual([['idempotency-key']]);
  });

  it('rejects a missing header with an issue on the idempotency-key path', () => {
    expect(failurePaths(IdempotencyKeyHeader, {})).toEqual([['idempotency-key']]);
  });

  it('agrees with IdempotencyKey on the accepted value', () => {
    const key = 'order-2026-12-09';

    expect(IdempotencyKeyHeader.parse({ 'idempotency-key': key })['idempotency-key']).toBe(IdempotencyKey.parse(key));
  });

  it('keeps the input out of its issues', () => {
    const secret = 'SECRET-xyz';

    const result = IdempotencyKeyHeader.safeParse({ 'idempotency-key': `${secret} with space` });

    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain(secret);
  });
});
