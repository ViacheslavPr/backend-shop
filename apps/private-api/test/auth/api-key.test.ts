import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { digestApiKey, isApiKeyValid } from '../../src/auth/api-key.ts';

const KEY = 'k3y-ABCDEFGHIJKLMNOPQRSTUVWXYZ-012345';
const DIGEST = digestApiKey(KEY);

describe('digestApiKey', () => {
  it('is the SHA-256 of the UTF-8 key, always 32 bytes', () => {
    const expected = createHash('sha256').update(KEY, 'utf8').digest();

    expect(DIGEST).toBeInstanceOf(Buffer);
    expect(DIGEST).toHaveLength(32);
    expect(DIGEST.equals(expected)).toBe(true);
  });

  it('digests keys of different lengths to 32 bytes and different values', () => {
    const short = digestApiKey('a'.repeat(32));
    const long = digestApiKey('a'.repeat(1000));

    expect(short).toHaveLength(32);
    expect(long).toHaveLength(32);
    expect(short.equals(long)).toBe(false);
  });
});

describe('isApiKeyValid accepts', () => {
  it('the exact key', () => {
    expect(isApiKeyValid(KEY, DIGEST)).toBe(true);
  });
});

describe('isApiKeyValid rejects without throwing', () => {
  const lastCharChanged = `${KEY.slice(0, -1)}6`;
  const firstCharChanged = `X${KEY.slice(1)}`;

  it.each<[string, unknown]>([
    ['same length, last character changed', lastCharChanged],
    ['same length, first character changed', firstCharChanged],
    ['one character shorter', KEY.slice(0, -1)],
    ['one character longer', `${KEY}!`],
    ['the key plus x', `${KEY}x`],
    ['a 1000-character string', 'k'.repeat(1000)],
    ['the key in lower case', KEY.toLowerCase()],
    ['the key in upper case', KEY.toUpperCase()],
    ['the key with a leading space', ` ${KEY}`],
    ['the key with a trailing space', `${KEY} `],
    ['the empty string', ''],
    ['undefined', undefined],
    ['null', null],
    ['an array holding the key', [KEY]],
    ['a number', 12345],
    ['an object', { key: KEY }],
  ])('%s', (_name, provided) => {
    expect(isApiKeyValid(provided, DIGEST)).toBe(false);
  });

  it('every other key against a digest of another key', () => {
    expect(isApiKeyValid(KEY, digestApiKey(`${KEY}!`))).toBe(false);
  });
});
