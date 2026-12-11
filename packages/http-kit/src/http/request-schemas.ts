import { z } from 'zod';

export const CANONICAL_POSITIVE_INTEGER = /^[1-9][0-9]*$/;
export const MAX_INT4 = 2_147_483_647;

const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;
const MAX_CURSOR_LENGTH = 500;

function canonicalInteger(max: number): z.ZodType<number, string> {
  return z.string().regex(CANONICAL_POSITIVE_INTEGER).transform(Number).pipe(z.number().max(max));
}

export const StrictPageQuery = z.object({
  limit: canonicalInteger(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

export const StrictIdParam = z.object({ id: canonicalInteger(MAX_INT4) });
