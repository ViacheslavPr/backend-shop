import { INT4_MAX } from '@orders/contracts';
import { InvalidCursorError } from '../../errors/domain-errors/index.ts';
import type { CursorPosition } from '../types.ts';

// Written by to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') in orders/repositories/order-read; change both together.
// Year 0000 is valid for JS Date but not for PostgreSQL timestamptz (1 BC), so it is excluded here.
const UTC_MICROSECONDS_FORMAT = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
/** Length of `YYYY-MM-DDTHH:MM:SS.mmm`, the part a JS Date can represent. */
const MILLISECOND_PREFIX_LENGTH = 23;

/** Opaque, URL-safe cursor: base64url (no padding) of the position JSON. */
export function encodeCursor(position: CursorPosition): string {
  const json = JSON.stringify({ createdAt: position.createdAt, id: position.id });
  return Buffer.from(json, 'utf8').toString('base64url');
}

/** Any cursor encodeCursor could not have produced from a valid position → InvalidCursorError. */
export function decodeCursor(cursor: string): CursorPosition {
  const { createdAt, id } = parseFields(decodeCanonicalBase64url(cursor));
  if (!isValidCreatedAt(createdAt) || !isValidId(id)) {
    throw new InvalidCursorError();
  }
  return { createdAt, id };
}

// Node's decoder silently skips characters outside the alphabet; only an exact re-encoding proves the input canonical.
function decodeCanonicalBase64url(cursor: string): string {
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor) {
    throw new InvalidCursorError();
  }
  return bytes.toString('utf8');
}

function parseFields(json: string): { readonly createdAt: unknown; readonly id: unknown } {
  const parsed = parseJson(json);
  if (typeof parsed !== 'object' || parsed === null || !('createdAt' in parsed) || !('id' in parsed)) {
    throw new InvalidCursorError();
  }
  return { createdAt: parsed.createdAt, id: parsed.id };
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new InvalidCursorError();
  }
}

function isValidId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= INT4_MAX;
}

// The regex fixes the shape; the Date round trip rejects impossible calendar values (month 13, Feb 30, hour 24).
function isValidCreatedAt(createdAt: unknown): createdAt is string {
  if (typeof createdAt !== 'string' || !UTC_MICROSECONDS_FORMAT.test(createdAt)) {
    return false;
  }
  const date = new Date(createdAt);
  const prefix = createdAt.slice(0, MILLISECOND_PREFIX_LENGTH);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, MILLISECOND_PREFIX_LENGTH) === prefix;
}
