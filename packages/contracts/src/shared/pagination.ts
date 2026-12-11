import { z } from 'zod';

const MAX_KEY_LENGTH = 200;
const PRINTABLE_ASCII = /^[\x21-\x7E]+$/;
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 100;
const MAX_CURSOR_LENGTH = 500;

export const IdempotencyKey = z.string().min(1).max(MAX_KEY_LENGTH).regex(PRINTABLE_ASCII);

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});
export type PageQuery = z.infer<typeof PageQuery>;

export const page = <Item extends z.ZodType>(itemSchema: Item) =>
  z.object({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
  });
