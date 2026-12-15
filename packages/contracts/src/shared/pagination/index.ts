import { z } from 'zod';

export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
/** Printable ASCII without space: what an Idempotency-Key may contain. */
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]+$/;
export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
export const MAX_CURSOR_LENGTH = 500;

export const IdempotencyKey = z.string().min(1).max(MAX_IDEMPOTENCY_KEY_LENGTH).regex(IDEMPOTENCY_KEY_PATTERN);

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});
export type PageQuery = z.infer<typeof PageQuery>;

export const page = <Item extends z.ZodType>(
  itemSchema: Item,
): z.ZodObject<{ items: z.ZodArray<Item>; nextCursor: z.ZodNullable<z.ZodString> }> =>
  z.object({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
  });
