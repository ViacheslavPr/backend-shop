import { z } from 'zod';

export const MIN_ERROR_STATUS = 400;
export const MAX_ERROR_STATUS = 599;

export const ProblemDetails = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int().min(MIN_ERROR_STATUS).max(MAX_ERROR_STATUS),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.string().optional(),
  requestId: z.string().min(1),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ProblemDetails = z.infer<typeof ProblemDetails>;
