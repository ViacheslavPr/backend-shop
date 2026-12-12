import { z } from 'zod';
import { INT4_MAX } from '@orders/contracts';

export const CANONICAL_POSITIVE_INTEGER = /^[1-9][0-9]*$/;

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

export const StrictIdParam = z.object({ id: canonicalInteger(INT4_MAX) });
