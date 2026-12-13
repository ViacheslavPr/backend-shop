import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { IdempotencyKey, MAX_IDEMPOTENCY_KEY_LENGTH } from '@orders/contracts';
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
