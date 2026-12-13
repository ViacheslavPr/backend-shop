import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DEFAULT_PAGE_LIMIT, IdempotencyKeyHeader, MAX_IDEMPOTENCY_KEY_LENGTH } from '@orders/contracts';
import { OptionalIdempotencyKeyHeader, StatusPageQuery } from './index.ts';

/** Non-ASCII on purpose (`\u` escapes keep this file free of literal Cyrillic): the key allows printable ASCII only. */
const NON_ASCII_KEY = '\u043a\u043b\u044e\u0447';

function failurePaths(schema: z.ZodType, value: unknown): readonly (readonly PropertyKey[])[] | undefined {
  return schema.safeParse(value).error?.issues.map((issue) => issue.path);
}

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
    ['non-ASCII', NON_ASCII_KEY],
  ])('rejects a key that is %s, by the same rules as the required header', (_name, key) => {
    expect(failurePaths(OptionalIdempotencyKeyHeader, { 'idempotency-key': key })).toEqual([['idempotency-key']]);
    expect(failurePaths(IdempotencyKeyHeader, { 'idempotency-key': key })).toEqual([['idempotency-key']]);
  });
});

describe('StatusPageQuery (GET /orders)', () => {
  it('takes a status with the page defaults', () => {
    expect(StatusPageQuery.parse({ status: 'CREATED' })).toEqual({ status: 'CREATED', limit: DEFAULT_PAGE_LIMIT });
  });

  it('rejects a missing or unknown status on the status path', () => {
    expect(failurePaths(StatusPageQuery, {})).toEqual([['status']]);
    expect(failurePaths(StatusPageQuery, { status: 'LOST' })).toEqual([['status']]);
  });
});
