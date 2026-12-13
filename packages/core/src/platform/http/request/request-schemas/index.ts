import { z } from 'zod';
import { DEFAULT_PAGE_LIMIT, INT4_MAX, MAX_CURSOR_LENGTH, MAX_PAGE_LIMIT } from '@orders/contracts';

export const CANONICAL_POSITIVE_INTEGER = /^[1-9][0-9]*$/;
/** The smallest canonical positive integer: the lower bound of every id and page size. */
export const MIN_CANONICAL_INTEGER = 1;

function canonicalInteger(max: number): z.ZodType<number, string> {
  return z.string().regex(CANONICAL_POSITIVE_INTEGER).transform(Number).pipe(z.number().max(max));
}

// The input JSON schema of a transform pipe keeps only the string and its pattern, so the numeric bounds and the
// default are stated again in x- fields and the description. Zod drops `default` and `examples` from the input JSON
// of a transform (they would be output values), hence `x-default` and no examples.
export const StrictPageQuery = z.object({
  limit: canonicalInteger(MAX_PAGE_LIMIT)
    .default(DEFAULT_PAGE_LIMIT)
    .meta({
      description: `Page size: an integer ${String(MIN_CANONICAL_INTEGER)}-${String(MAX_PAGE_LIMIT)} in canonical decimal form (no sign, no leading zeros); ${String(DEFAULT_PAGE_LIMIT)} when absent.`,
      'x-default': DEFAULT_PAGE_LIMIT,
      'x-minimum': MIN_CANONICAL_INTEGER,
      'x-maximum': MAX_PAGE_LIMIT,
    }),
  cursor: z
    .string()
    .min(1)
    .max(MAX_CURSOR_LENGTH)
    .optional()
    .meta({ description: 'Opaque base64url cursor: nextCursor of the previous page. Absent for the first page; a malformed one answers 400 INVALID_CURSOR.' }),
});

export const StrictIdParam = z.object({
  id: canonicalInteger(INT4_MAX).meta({
    description: `Positive integer id in canonical decimal form (no sign, no leading zeros), at most ${String(INT4_MAX)}.`,
    'x-minimum': MIN_CANONICAL_INTEGER,
    'x-maximum': INT4_MAX,
  }),
});
