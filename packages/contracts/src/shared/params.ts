import { z } from 'zod';
import { INT4_MAX } from './limits.ts';

export const IdParam = z.object({
  id: z.coerce.number().int().min(1).max(INT4_MAX),
});
export type IdParam = z.infer<typeof IdParam>;
