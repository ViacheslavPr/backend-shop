import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DEFAULT_PAGE_LIMIT, INT4_MAX, MAX_CURSOR_LENGTH, MAX_PAGE_LIMIT, PageQuery } from '@orders/contracts';
import { CANONICAL_POSITIVE_INTEGER, StrictIdParam, StrictPageQuery } from '../../../../http.ts';

const VALID_LIMITS: readonly (readonly [string, number])[] = [
  ['1', 1],
  ['5', 5],
  [String(DEFAULT_PAGE_LIMIT), DEFAULT_PAGE_LIMIT],
  [String(MAX_PAGE_LIMIT - 1), MAX_PAGE_LIMIT - 1],
  [String(MAX_PAGE_LIMIT), MAX_PAGE_LIMIT],
];

const INVALID_LIMITS: readonly (readonly [string, unknown])[] = [
  ['0', '0'],
  [String(MAX_PAGE_LIMIT + 1), String(MAX_PAGE_LIMIT + 1)],
  ['05', '05'],
  ['+5', '+5'],
  ['-1', '-1'],
  ['5.0', '5.0'],
  ['1e1', '1e1'],
  ['0x10', '0x10'],
  ['leading space', ' 5'],
  ['trailing space', '5 '],
  ['arabic-indic digits', '١٠'],
  ['true', 'true'],
  ['empty string', ''],
  ['repeated parameter (array)', ['1', '2']],
  ['number instead of string', 5],
];

const VALID_IDS: readonly (readonly [string, number])[] = [
  ['1', 1],
  ['42', 42],
  [String(INT4_MAX), INT4_MAX],
];

const INVALID_IDS: readonly (readonly [string, unknown])[] = [
  ['0', '0'],
  ['int4 max + 1', String(INT4_MAX + 1)],
  ['01', '01'],
  ['1e1', '1e1'],
  ['-1', '-1'],
  ['+1', '+1'],
  ['1.0', '1.0'],
  ['0x1', '0x1'],
  ['space', ' 1'],
  ['empty', ''],
  ['array', ['1', '2']],
  ['arabic-indic digits', '١'],
];

function failurePaths(schema: z.ZodType, value: unknown): readonly (readonly PropertyKey[])[] | undefined {
  return schema.safeParse(value).error?.issues.map((issue) => issue.path);
}

describe('CANONICAL_POSITIVE_INTEGER', () => {
  it.each([['1'], ['10'], [String(INT4_MAX + 1)], ['99999999999999999999']])('matches %s', (value) => {
    expect(CANONICAL_POSITIVE_INTEGER.test(value)).toBe(true);
  });

  it.each([['0'], ['01'], ['+1'], ['-1'], ['1.0'], ['1e1'], ['0x1'], [' 1'], ['1 '], ['1\n'], [''], ['١']])(
    'does not match %j',
    (value) => {
      expect(CANONICAL_POSITIVE_INTEGER.test(value)).toBe(false);
    },
  );
});

describe('StrictPageQuery limit', () => {
  it.each(VALID_LIMITS)('accepts limit %s as the number %d', (raw, expected) => {
    expect(StrictPageQuery.parse({ limit: raw })).toEqual({ limit: expected });
  });

  it('defaults limit to 20 when absent', () => {
    expect(StrictPageQuery.parse({})).toEqual({ limit: DEFAULT_PAGE_LIMIT });
  });

  it.each(INVALID_LIMITS)('rejects limit %s with an issue on the limit path', (_name, raw) => {
    expect(failurePaths(StrictPageQuery, { limit: raw })).toEqual([['limit']]);
  });

  it('ignores unknown query parameters', () => {
    expect(StrictPageQuery.parse({ limit: '3', foo: 'bar', other: ['x', 'y'] })).toEqual({ limit: 3 });
  });
});

describe('StrictPageQuery cursor', () => {
  it.each([
    ['1 character', 'a'],
    ['500 characters', 'c'.repeat(MAX_CURSOR_LENGTH)],
  ])('accepts a cursor of %s', (_name, cursor) => {
    expect(StrictPageQuery.parse({ cursor })).toEqual({ limit: DEFAULT_PAGE_LIMIT, cursor });
  });

  it.each([
    ['empty', ''],
    ['501 characters', 'c'.repeat(MAX_CURSOR_LENGTH + 1)],
    ['array', ['a', 'b']],
    ['number', 5],
  ])('rejects a cursor that is %s with an issue on the cursor path', (_name, cursor) => {
    expect(failurePaths(StrictPageQuery, { cursor })).toEqual([['cursor']]);
  });

  it('leaves cursor out of the result when absent', () => {
    expect(Object.keys(StrictPageQuery.parse({ limit: '2' }))).toEqual(['limit']);
  });

  it('reports limit and cursor problems together', () => {
    expect(failurePaths(StrictPageQuery, { limit: '0', cursor: '' })).toEqual([['limit'], ['cursor']]);
  });
});

describe('StrictPageQuery and the contracts PageQuery (seam)', () => {
  it.each([['1'], [String(DEFAULT_PAGE_LIMIT)], [String(MAX_PAGE_LIMIT)]])(
    'gives the same result as PageQuery for limit %s',
    (limit) => {
      expect(StrictPageQuery.parse({ limit })).toEqual(PageQuery.parse({ limit }));
    },
  );

  it('gives the same default as PageQuery', () => {
    expect(StrictPageQuery.parse({})).toEqual(PageQuery.parse({}));
  });

  it('produces a value assignable to the contracts PageQuery type', () => {
    const asContract: PageQuery = StrictPageQuery.parse({ limit: '7', cursor: 'abc' });

    expect(asContract).toEqual({ limit: 7, cursor: 'abc' });
  });

  it.each([[String(MAX_PAGE_LIMIT + 1)], ['0'], ['1000']])(
    'both reject limit %j (limit constants must not drift)',
    (limit) => {
      expect(PageQuery.safeParse({ limit }).success).toBe(false);
      expect(StrictPageQuery.safeParse({ limit }).success).toBe(false);
    },
  );

  it.each([['1'], [String(MAX_PAGE_LIMIT)]])('both accept the boundary limit %j', (limit) => {
    expect(PageQuery.safeParse({ limit }).success).toBe(true);
    expect(StrictPageQuery.safeParse({ limit }).success).toBe(true);
  });

  it.each([['0x10'], ['1e1'], [' 5'], ['+5'], ['05']])(
    'tightens: PageQuery accepts limit %j, StrictPageQuery does not',
    (limit) => {
      expect(PageQuery.safeParse({ limit }).success).toBe(true);
      expect(StrictPageQuery.safeParse({ limit }).success).toBe(false);
    },
  );
});

describe('StrictIdParam', () => {
  it.each(VALID_IDS)('accepts id %s as the number %d', (raw, expected) => {
    expect(StrictIdParam.parse({ id: raw })).toEqual({ id: expected });
  });

  it.each(INVALID_IDS)('rejects id %s with an issue on the id path', (_name, raw) => {
    expect(failurePaths(StrictIdParam, { id: raw })).toEqual([['id']]);
  });

  it('rejects a missing id', () => {
    expect(failurePaths(StrictIdParam, {})).toEqual([['id']]);
  });
});

describe('validation issues never echo the input', () => {
  const SECRET_INPUT = 'SECRET-xyz';

  it.each([
    ['limit', StrictPageQuery, { limit: SECRET_INPUT }],
    ['id', StrictIdParam, { id: SECRET_INPUT }],
  ])('issues for a bad %s do not contain the input', (_name, schema, input) => {
    const result = schema.safeParse(input);

    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain(SECRET_INPUT);
  });
});

describe('INT4_MAX', () => {
  it('is the int4 maximum, the largest id StrictIdParam accepts', () => {
    expect(StrictIdParam.safeParse({ id: String(INT4_MAX) }).success).toBe(true);
    expect(StrictIdParam.safeParse({ id: String(INT4_MAX + 1) }).success).toBe(false);
  });
});
