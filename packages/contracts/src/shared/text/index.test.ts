import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { issuesOf, parseOk } from '../../testing/issues/index.ts';
import { plainText } from './index.ts';

const PlainString = z.string().check(plainText);

describe('plainText', () => {
  it.each([
    ['ASCII letters and inner spaces', 'Ada Buyer'],
    ['Latin letters with diacritics', 'Zo\u00EB Br\u00FCck'],
    ['an emoji (a well-formed surrogate pair)', 'Ada 🌸'],
    ['the last code point before DEL (U+007E)', 'a~b'],
    ['the first code point after DEL (U+0080)', 'a\u0080b'],
    ['the first code point after the C0 block (U+0020)', 'a b'],
    ['the empty string (length rules are not its job)', ''],
  ])('accepts %s unchanged', (_case, input) => {
    expect(parseOk(PlainString, input)).toBe(input);
  });

  it.each([
    ['U+0000 (PostgreSQL text cannot hold it)', 'A\u0000B'],
    ['U+0001', 'A\u0001B'],
    ['a tab', 'A\tB'],
    ['a line feed', 'A\nB'],
    ['U+001F (last C0 control)', 'A\u001FB'],
    ['DEL (U+007F)', 'A\u007FB'],
    ['a lone high surrogate', 'A\uD800B'],
    ['a lone low surrogate', 'A\uDC00B'],
    ['a high surrogate at the end', 'AB\uD83C'],
    ['a pair in the wrong order', '\uDF38\uD83C'],
  ])('rejects %s with one custom issue', (_case, input) => {
    expect(issuesOf(PlainString, input)).toEqual([{ code: 'custom', path: [] }]);
  });
});
