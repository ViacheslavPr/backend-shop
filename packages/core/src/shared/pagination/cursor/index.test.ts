import { describe, expect, expectTypeOf, it } from 'vitest';
import { InvalidCursorError, decodeCursor, encodeCursor } from '../../../index.ts';
import { INT4_MAX } from '@orders/contracts';
import type { CursorPosition } from '../types.ts';
import type { LabelledCursorPosition } from '../../../testing/types.ts';

/** base64url of arbitrary text: well-formed transport, but not a cursor encodeCursor produced. */
function craftCursor(json: string): string {
  return Buffer.from(json, 'utf8').toString('base64url');
}

const AT = '2026-12-01T10:00:00.123456Z';

function expectInvalidCursor(error: unknown): void {
  expect(error).toBeInstanceOf(InvalidCursorError);
  expect(error).toMatchObject({ code: 'INVALID_CURSOR', message: 'Pagination cursor is invalid' });
}

/** decodeCursor is synchronous; returns what it threw, fails the test if it returned. */
function decodeFailure(cursor: string): unknown {
  try {
    decodeCursor(cursor);
  } catch (error: unknown) {
    return error;
  }
  throw new Error(`Expected decodeCursor(${JSON.stringify(cursor)}) to throw`);
}

/**
 * What a round trip of an invalid position throws. Whether encodeCursor already refuses it or only decodeCursor
 * does is left open: either way the caller must see InvalidCursorError, never a cursor that decodes.
 */
function roundTripFailure(position: CursorPosition): unknown {
  try {
    decodeCursor(encodeCursor(position));
  } catch (error: unknown) {
    return error;
  }
  throw new Error(`Expected the round trip of ${JSON.stringify(position)} to throw`);
}

describe('cursor types', () => {
  it('CursorPosition is { readonly createdAt: string; readonly id: number }; encode/decode use it', () => {
    expectTypeOf<CursorPosition>().toEqualTypeOf<{ readonly createdAt: string; readonly id: number }>();
    expectTypeOf(encodeCursor).parameter(0).toEqualTypeOf<CursorPosition>();
    expectTypeOf(encodeCursor).returns.toEqualTypeOf<string>();
    expectTypeOf(decodeCursor).parameter(0).toEqualTypeOf<string>();
    expectTypeOf(decodeCursor).returns.toEqualTypeOf<CursorPosition>();
  });
});

describe('cursor round trip', () => {
  it.each([
    { label: 'id 1 (smallest serial id)', position: { createdAt: AT, id: 1 } },
    { label: 'id int4 max (largest serial id)', position: { createdAt: AT, id: INT4_MAX } },
    { label: 'the Unix epoch', position: { createdAt: '1970-01-01T00:00:00.000000Z', id: 7 } },
    {
      label: 'year 0001 (first year PostgreSQL timestamptz accepts in AD)',
      position: { createdAt: '0001-01-01T00:00:00.000000Z', id: 1 },
    },
    { label: 'the last microsecond of a year', position: { createdAt: '2026-12-31T23:59:59.999999Z', id: 9 } },
  ] satisfies readonly LabelledCursorPosition[])('decodeCursor(encodeCursor(p)) equals p — $label', ({ position }) => {
    // Act
    const decoded = decodeCursor(encodeCursor(position));

    // Assert
    expect(decoded).toEqual(position);
  });

  it('two positions differing only in microseconds (same millisecond) round-trip distinctly', () => {
    // Arrange
    const earlier = { createdAt: '2026-12-01T10:00:00.123400Z', id: 3 };
    const later = { createdAt: '2026-12-01T10:00:00.123456Z', id: 3 };

    // Act
    const earlierCursor = encodeCursor(earlier);
    const laterCursor = encodeCursor(later);

    // Assert
    expect(earlierCursor).not.toBe(laterCursor);
    expect([decodeCursor(earlierCursor), decodeCursor(laterCursor)]).toEqual([earlier, later]);
  });
});

describe('cursor is opaque but URL-safe', () => {
  it('uses only the base64url alphabet (no padding, no "+", "/" or "=")', () => {
    // Act
    const cursor = encodeCursor({ createdAt: AT, id: 42 });

    // Assert
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('a position outside the CursorPosition rules never yields a usable cursor (InvalidCursorError)', () => {
  it.each([
    { label: 'createdAt with 3 fractional digits', position: { createdAt: '2026-12-01T10:00:00.123Z', id: 5 } },
    { label: 'createdAt without Z', position: { createdAt: '2026-12-01T10:00:00.123456', id: 5 } },
    {
      label: 'createdAt with a +00:00 offset instead of Z',
      position: { createdAt: '2026-12-01T10:00:00.123456+00:00', id: 5 },
    },
    { label: 'createdAt with 7 fractional digits', position: { createdAt: '2026-12-01T10:00:00.1234567Z', id: 5 } },
    { label: 'createdAt without fraction', position: { createdAt: '2026-12-01T10:00:00Z', id: 5 } },
    { label: 'createdAt impossible date', position: { createdAt: '2026-13-45T10:00:00.123456Z', id: 5 } },
    { label: 'createdAt empty', position: { createdAt: '', id: 5 } },
    {
      label: 'createdAt year 0000 (JS Date accepts it, PostgreSQL rejects it)',
      position: { createdAt: '0000-01-01T00:00:00.000000Z', id: 5 },
    },
    { label: 'id 0 (first invalid below 1)', position: { createdAt: AT, id: 0 } },
    { label: 'id -1', position: { createdAt: AT, id: -1 } },
    { label: 'id int4 max + 1 (2147483648)', position: { createdAt: AT, id: INT4_MAX + 1 } },
    { label: 'fractional id', position: { createdAt: AT, id: 1.5 } },
  ] satisfies readonly LabelledCursorPosition[])('$label', ({ position }) => {
    // Act
    const error = roundTripFailure(position);

    // Assert
    expectInvalidCursor(error);
  });
});

describe('decodeCursor rejects tampered or garbage cursors with InvalidCursorError (payloads are foreign guesses, not the pinned format)', () => {
  it.each([
    { label: 'empty string', cursor: '' },
    { label: '"@@@" (not base64url at all)', cursor: '@@@' },
    { label: 'valid base64url of non-JSON text', cursor: craftCursor('not json') },
    { label: 'JSON null', cursor: craftCursor('null') },
    { label: 'JSON array', cursor: craftCursor(`["${AT}",5]`) },
    { label: 'JSON number', cursor: craftCursor('42') },
    { label: 'empty object', cursor: craftCursor('{}') },
    { label: 'missing id', cursor: craftCursor(`{"createdAt":"${AT}"}`) },
    { label: 'missing createdAt', cursor: craftCursor('{"id":5}') },
    { label: 'id = int4 max + 1 (2147483648)', cursor: craftCursor(`{"createdAt":"${AT}","id":${INT4_MAX + 1}}`) },
    { label: 'id = 0', cursor: craftCursor(`{"createdAt":"${AT}","id":0}`) },
    { label: 'id = -1', cursor: craftCursor(`{"createdAt":"${AT}","id":-1}`) },
    { label: 'fractional id', cursor: craftCursor(`{"createdAt":"${AT}","id":1.5}`) },
    { label: 'id as a string', cursor: craftCursor(`{"createdAt":"${AT}","id":"5"}`) },
    { label: 'createdAt not a date', cursor: craftCursor('{"createdAt":"yesterday","id":5}') },
    { label: 'createdAt impossible date', cursor: craftCursor('{"createdAt":"2026-13-45T10:00:00.000Z","id":5}') },
    { label: 'createdAt null', cursor: craftCursor('{"createdAt":null,"id":5}') },
    { label: 'base64url of JSON with wrong value types', cursor: craftCursor('{"createdAt":5,"id":"x"}') },
  ])('$label', ({ cursor }) => {
    // Act
    const error = decodeFailure(cursor);

    // Assert
    expectInvalidCursor(error);
  });

  it.each([
    { label: '"!!" appended', tamper: (cursor: string): string => `${cursor}!!` },
    { label: '"=" padding appended', tamper: (cursor: string): string => `${cursor}=` },
    { label: 'a "+" inserted (standard-base64 alphabet)', tamper: (cursor: string): string => `+${cursor}` },
  ])('a genuine cursor with $label (Node base64url decoding would silently skip it)', ({ tamper }) => {
    // Arrange
    const genuine = encodeCursor({ createdAt: AT, id: 5 });

    // Act
    const error = decodeFailure(tamper(genuine));

    // Assert
    expectInvalidCursor(error);
  });
});
