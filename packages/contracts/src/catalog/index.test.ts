import { describe, expect, it } from 'vitest';
import { CreateProductRequest, ProductDto, UpdateProductPriceRequest } from '../index.ts';
import { INT4_MAX } from '../shared/limits/index.ts';
import { issuesOf, parseOk, str } from '../testing/issues/index.ts';
import { ISO_TIMESTAMP } from '../testing/iso-timestamp/index.ts';
import { NOT_PLAIN_TEXT } from '../testing/not-plain-text/index.ts';

const VALID_PRODUCT = {
  id: 1,
  name: 'Coffee beans 1 kg',
  priceMinor: 129_900,
  createdAt: ISO_TIMESTAMP,
  updatedAt: '2026-12-09T11:30:00.000Z',
} as const;

/** priceMinor rules are shared by CreateProductRequest and UpdateProductPriceRequest (int kopecks 0..int4 max). */
const ACCEPTED_PRICES = [
  ['0 (free, min)', 0],
  ['1', 1],
  ['int4 max', INT4_MAX],
] as const;

const REJECTED_PRICES = [
  ['-1', -1, 'too_small'],
  ['int4 max + 1', INT4_MAX + 1, 'too_big'],
  ['a float', 99.5, 'invalid_type'],
  ['NaN', Number.NaN, 'invalid_type'],
  ['Infinity', Number.POSITIVE_INFINITY, 'invalid_type'],
  ['a numeric string (JSON body, no coercion)', '100', 'invalid_type'],
  ['null', null, 'invalid_type'],
] as const;

describe('ProductDto', () => {
  it('accepts a complete product unchanged', () => {
    expect(parseOk(ProductDto, VALID_PRODUCT)).toEqual(VALID_PRODUCT);
  });

  it.each([
    ['createdAt', new Date(ISO_TIMESTAMP), 'invalid_type'],
    ['createdAt', '2026-12-09', 'invalid_format'],
    ['updatedAt', 'yesterday', 'invalid_format'],
  ])('rejects %s given %j (DTO time is an ISO datetime string)', (field, value, code) => {
    expect(issuesOf(ProductDto, { ...VALID_PRODUCT, [field]: value })).toEqual([{ code, path: [field] }]);
  });

  it.each([
    ['id', 1.5],
    ['priceMinor', 10.01],
  ])('rejects a float %s', (field, value) => {
    expect(issuesOf(ProductDto, { ...VALID_PRODUCT, [field]: value })).toEqual([
      { code: 'invalid_type', path: [field] },
    ]);
  });

  it('reports every missing field of an empty object', () => {
    expect(issuesOf(ProductDto, {})).toEqual([
      { code: 'invalid_type', path: ['createdAt'] },
      { code: 'invalid_type', path: ['id'] },
      { code: 'invalid_type', path: ['name'] },
      { code: 'invalid_type', path: ['priceMinor'] },
      { code: 'invalid_type', path: ['updatedAt'] },
    ]);
  });
});

describe('CreateProductRequest', () => {
  const VALID = { name: 'Tea', priceMinor: 45_000 } as const;

  it('accepts a valid request unchanged', () => {
    expect(parseOk(CreateProductRequest, VALID)).toEqual(VALID);
  });

  it.each([
    ['1 char (min)', 'T'],
    ['200 chars (max)', str(200)],
    // Non-ASCII on purpose: two-byte letters show the limit counts characters, not bytes; the emoji name is Unicode.
    ['200 Cyrillic chars', str(200, 'Ч')],
    ['unicode with emoji', 'Чай улун 🍵'],
  ])('accepts name of %s', (_case, name) => {
    expect(parseOk(CreateProductRequest, { ...VALID, name }).name).toBe(name);
  });

  it.each([
    ['empty', '', 'too_small'],
    ['201 chars', str(201), 'too_big'],
    // Non-ASCII on purpose: one two-byte letter over the character limit.
    ['201 Cyrillic chars', str(201, 'Ч'), 'too_big'],
    ['a number', 7, 'invalid_type'],
  ])('rejects name that is %s', (_case, name, code) => {
    expect(issuesOf(CreateProductRequest, { ...VALID, name })).toEqual([{ code, path: ['name'] }]);
  });

  it.each(NOT_PLAIN_TEXT)('rejects a name containing %s with one custom issue', (_case, inner) => {
    expect(issuesOf(CreateProductRequest, { ...VALID, name: `Te${inner}a` })).toEqual([
      { code: 'custom', path: ['name'] },
    ]);
  });

  it.each(ACCEPTED_PRICES)('accepts priceMinor %s', (_case, priceMinor) => {
    expect(parseOk(CreateProductRequest, { ...VALID, priceMinor }).priceMinor).toBe(priceMinor);
  });

  it.each(REJECTED_PRICES)('rejects priceMinor %s', (_case, priceMinor, code) => {
    expect(issuesOf(CreateProductRequest, { ...VALID, priceMinor })).toEqual([{ code, path: ['priceMinor'] }]);
  });

  it('accepts both limits at their maximum at once', () => {
    const input = { name: str(200), priceMinor: INT4_MAX };

    expect(parseOk(CreateProductRequest, input)).toEqual(input);
  });

  it('reports both limits exceeded at once', () => {
    expect(issuesOf(CreateProductRequest, { name: str(201), priceMinor: INT4_MAX + 1 })).toEqual([
      { code: 'too_big', path: ['name'] },
      { code: 'too_big', path: ['priceMinor'] },
    ]);
  });
});

describe('UpdateProductPriceRequest', () => {
  it.each(ACCEPTED_PRICES)('accepts priceMinor %s unchanged', (_case, priceMinor) => {
    expect(parseOk(UpdateProductPriceRequest, { priceMinor })).toEqual({ priceMinor });
  });

  it.each(REJECTED_PRICES)('rejects priceMinor %s', (_case, priceMinor, code) => {
    expect(issuesOf(UpdateProductPriceRequest, { priceMinor })).toEqual([{ code, path: ['priceMinor'] }]);
  });

  it('rejects a missing priceMinor', () => {
    expect(issuesOf(UpdateProductPriceRequest, {})).toEqual([{ code: 'invalid_type', path: ['priceMinor'] }]);
  });
});
