import { z } from 'zod';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { IdempotencyKey, PageQuery, ProductDto, page } from '../../index.ts';
import { issuesOf, parseOk, str } from '../../testing/issues/index.ts';
import { ISO_TIMESTAMP } from '../../testing/iso-timestamp/index.ts';

describe('IdempotencyKey', () => {
  it.each([
    ['1 char (min)', 'k'],
    ['200 chars (max)', str(200)],
    ['"!" (0x21, first printable)', '!'],
    ['"~" (0x7E, last printable)', '~'],
    ['a UUID', '0b8f6b52-3c1e-4d7a-9f00-1a2b3c4d5e6f'],
    ['all punctuation', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'],
  ])('accepts %s unchanged', (_case, key) => {
    expect(parseOk(IdempotencyKey, key)).toBe(key);
  });

  it('rejects an empty key as too short', () => {
    expect(issuesOf(IdempotencyKey, '')).toContainEqual({ code: 'too_small', path: [] });
  });

  it('rejects 201 printable chars as too long', () => {
    expect(issuesOf(IdempotencyKey, str(201))).toEqual([{ code: 'too_big', path: [] }]);
  });

  it.each([
    ['a space (0x20)', 'order 1'],
    ['leading space', ' order-1'],
    ['a tab', 'order\t1'],
    ['a newline', 'order-1\n'],
    ['DEL (0x7F)', 'order-1\u007F'],
    ['a NUL byte', 'order-1\u0000'],
    // Non-ASCII on purpose: the key allows printable ASCII only.
    ['Cyrillic letters', 'заказ-1'],
    ['an emoji', 'order-🎁'],
    ['a non-breaking space', 'order 1'],
  ])('rejects a key containing %s', (_case, key) => {
    expect(issuesOf(IdempotencyKey, key)).toEqual([{ code: 'invalid_format', path: [] }]);
  });

  it('rejects a non-string', () => {
    expect(issuesOf(IdempotencyKey, 12345)).toEqual([{ code: 'invalid_type', path: [] }]);
  });
});

describe('PageQuery', () => {
  it('defaults limit to 20 when absent', () => {
    expect(parseOk(PageQuery, {})).toEqual({ limit: 20 });
  });

  it.each([
    ['"1" (min)', '1', 1],
    ['"20"', '20', 20],
    ['"100" (max)', '100', 100],
    ['a number 50', 50, 50],
  ])('coerces limit %s from the query string', (_case, limit, expected) => {
    expect(parseOk(PageQuery, { limit })).toEqual({ limit: expected });
  });

  it.each([
    ['"0"', '0', 'too_small'],
    ['"-1"', '-1', 'too_small'],
    ['"101"', '101', 'too_big'],
    ['"1.5"', '1.5', 'invalid_type'],
    ['"abc"', 'abc', 'invalid_type'],
  ])('rejects limit %s', (_case, limit, code) => {
    expect(issuesOf(PageQuery, { limit })).toEqual([{ code, path: ['limit'] }]);
  });

  it.each([
    ['1 char (min)', 'c'],
    ['500 chars (max)', str(500)],
    ['base64url', 'eyJjIjoiMjAyNi0xMi0wOVQxMDowMDowMC4wMDBaIiwiaSI6MTB9'],
  ])('accepts cursor of %s unchanged', (_case, cursor) => {
    expect(parseOk(PageQuery, { cursor })).toEqual({ limit: 20, cursor });
  });

  it.each([
    ['empty', '', 'too_small'],
    ['501 chars', str(501), 'too_big'],
  ])('rejects cursor that is %s', (_case, cursor, code) => {
    expect(issuesOf(PageQuery, { cursor })).toEqual([{ code, path: ['cursor'] }]);
  });

  it('parses limit and cursor together', () => {
    expect(parseOk(PageQuery, { limit: '5', cursor: 'abc' })).toEqual({ limit: 5, cursor: 'abc' });
  });

  it('infers limit as always present after parsing and cursor as optional', () => {
    expectTypeOf<PageQuery>().toEqualTypeOf<{ limit: number; cursor?: string | undefined }>();
  });
});

describe('page(itemSchema)', () => {
  const ProductPage = page(ProductDto);
  const PRODUCT = {
    id: 1,
    name: 'Coffee',
    priceMinor: 100,
    createdAt: ISO_TIMESTAMP,
    updatedAt: ISO_TIMESTAMP,
  } as const;

  it.each([
    ['last page', { items: [PRODUCT], nextCursor: null }],
    ['page with a next cursor', { items: [PRODUCT], nextCursor: 'next' }],
    ['empty page', { items: [], nextCursor: null }],
  ])('accepts a %s unchanged', (_case, input) => {
    expect(parseOk(ProductPage, input)).toEqual(input);
  });

  it('rejects a missing nextCursor (must be explicit null on the last page)', () => {
    expect(issuesOf(ProductPage, { items: [] })).toEqual([{ code: 'invalid_type', path: ['nextCursor'] }]);
  });

  it('validates every item with the given schema', () => {
    const input = { items: [PRODUCT, { ...PRODUCT, priceMinor: 1.5 }], nextCursor: null };

    expect(issuesOf(ProductPage, input)).toEqual([{ code: 'invalid_type', path: ['items', 1, 'priceMinor'] }]);
  });

  it('is generic over the item schema', () => {
    const IntPage = page(z.int());

    expect(parseOk(IntPage, { items: [1, 2], nextCursor: null })).toEqual({ items: [1, 2], nextCursor: null });
    expect(issuesOf(IntPage, { items: ['1'], nextCursor: null })).toEqual([
      { code: 'invalid_type', path: ['items', 0] },
    ]);
  });

  it('infers items from the item schema', () => {
    expectTypeOf<z.infer<typeof ProductPage>['items'][number]['priceMinor']>().toEqualTypeOf<number>();
    expectTypeOf<z.infer<typeof ProductPage>['nextCursor']>().toEqualTypeOf<string | null>();
  });
});
