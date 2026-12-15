import type { z } from 'zod';
import { DEFAULT_PAGE_LIMIT, INT4_MAX, MAX_CURSOR_LENGTH, MAX_PAGE_LIMIT } from '@orders/contracts';
import {
  CANONICAL_POSITIVE_INTEGER,
  MIN_CANONICAL_INTEGER,
  StrictIdParam,
  StrictPageQuery,
} from '../../../platform/http/request/request-schemas/index.ts';

function descriptionOf(schema: z.ZodType): string | undefined {
  return schema.meta()?.description;
}

/** The id path parameter of StrictIdParam: the wire string, with its int4 bounds stated as x- fields. */
export const STRICT_ID_JSON = {
  type: 'string',
  pattern: CANONICAL_POSITIVE_INTEGER.source,
  description: descriptionOf(StrictIdParam.shape.id),
  'x-minimum': MIN_CANONICAL_INTEGER,
  'x-maximum': INT4_MAX,
} as const;

/** The limit query parameter of StrictPageQuery: the wire string, with bounds and default as x- fields. */
export const PAGE_LIMIT_JSON = {
  type: 'string',
  pattern: CANONICAL_POSITIVE_INTEGER.source,
  description: descriptionOf(StrictPageQuery.shape.limit),
  'x-default': DEFAULT_PAGE_LIMIT,
  'x-minimum': MIN_CANONICAL_INTEGER,
  'x-maximum': MAX_PAGE_LIMIT,
} as const;

/** The cursor query parameter of StrictPageQuery. */
export const PAGE_CURSOR_JSON = {
  type: 'string',
  minLength: 1,
  maxLength: MAX_CURSOR_LENGTH,
  description: descriptionOf(StrictPageQuery.shape.cursor),
} as const;
