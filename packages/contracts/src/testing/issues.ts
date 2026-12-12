import type { z } from 'zod';

/** The reason a schema rejected an input: Zod issue code + path to the offending value. */
export interface IssueSummary {
  readonly code: string;
  readonly path: readonly PropertyKey[];
}

/** Parses `input`; a rejection is a test failure carrying the issues. */
export function parseOk<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Error(`Expected input to be accepted, got issues: ${JSON.stringify(result.error.issues)}`);
  }
  return result.data;
}

/** Parses `input` expecting a rejection; returns the issues sorted by path. Acceptance is a test failure. */
export function issuesOf(schema: z.ZodType, input: unknown): IssueSummary[] {
  const result = schema.safeParse(input);
  if (result.success) {
    throw new Error(`Expected input to be rejected, got: ${JSON.stringify(result.data)}`);
  }
  return result.error.issues
    .map((issue): IssueSummary => ({ code: issue.code, path: issue.path }))
    .sort((a, b) => JSON.stringify(a.path).localeCompare(JSON.stringify(b.path)));
}

/** A string of exactly `length` UTF-16 code units. */
export function str(length: number, char = 'a'): string {
  return char.repeat(length);
}

export const INT4_MAX = 2147483647;
