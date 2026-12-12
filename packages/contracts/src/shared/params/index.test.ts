import { describe, expect, expectTypeOf, it } from 'vitest';
import { IdParam } from '../../index.ts';
import { INT4_MAX } from '../limits/index.ts';
import { issuesOf, parseOk } from '../../testing/issues/index.ts';

describe('IdParam (route params { id })', () => {
  it.each([
    ['"1" (min, from the URL)', '1', 1],
    ['1 (min, number)', 1, 1],
    ['"42"', '42', 42],
    ['"2147483647" (int4 max, from the URL)', String(INT4_MAX), INT4_MAX],
    ['2147483647 (int4 max, number)', INT4_MAX, INT4_MAX],
  ])('coerces id %s to an integer', (_case, id, expected) => {
    expect(parseOk(IdParam, { id })).toEqual({ id: expected });
  });

  it.each([
    ['"0" (below min)', '0', 'too_small'],
    ['0 (number, below min)', 0, 'too_small'],
    ['"-1"', '-1', 'too_small'],
    ['"2147483648" (int4 max + 1)', String(INT4_MAX + 1), 'too_big'],
    ['2147483648 (number, int4 max + 1)', INT4_MAX + 1, 'too_big'],
    ['"1.5" (not an integer)', '1.5', 'invalid_type'],
    ['"abc" (not a number)', 'abc', 'invalid_type'],
    ['"" (empty string coerces to 0)', '', 'too_small'],
  ])('rejects id %s with the exact issue on path id', (_case, id, code) => {
    expect(issuesOf(IdParam, { id })).toEqual([{ code, path: ['id'] }]);
  });

  it('rejects a missing id as invalid_type on path id', () => {
    expect(issuesOf(IdParam, {})).toEqual([{ code: 'invalid_type', path: ['id'] }]);
  });

  it('infers the parsed params as { id: number }', () => {
    expectTypeOf<IdParam>().toEqualTypeOf<{ id: number }>();
  });
});
