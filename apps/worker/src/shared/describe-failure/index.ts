import { NON_ERROR_NAME } from '@orders/core';

export const LAST_ERROR_MAX_LENGTH = 500;
const UNPRINTABLE = '<unprintable>';
const LINE_BREAKS = /\r?\n|\r/g;
// With the u flag a complete pair is one code point, so this matches only a pair cut in half.
const TRAILING_HIGH_SURROGATE = /[\uD800-\uDBFF]$/u;

// Values come from arbitrary thrown things: String(), name and message getters may all throw.
function text(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : `${NON_ERROR_NAME}: ${String(error)}`;
  } catch {
    return `${NON_ERROR_NAME}: ${UNPRINTABLE}`;
  }
}

function truncate(value: string): string {
  return value.slice(0, LAST_ERROR_MAX_LENGTH).replace(TRAILING_HIGH_SURROGATE, '');
}

/** One line "<name>: <message>"; no stack and no ioredis command/args, so it is safe to store. */
export function describeFailure(error: unknown): string {
  return truncate(text(error).replace(LINE_BREAKS, ' '));
}
