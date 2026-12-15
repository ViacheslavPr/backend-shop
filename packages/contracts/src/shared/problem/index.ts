import { z } from 'zod';

export const MIN_ERROR_STATUS = 400;
export const MAX_ERROR_STATUS = 599;

export const ProblemDetails = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.int().min(MIN_ERROR_STATUS).max(MAX_ERROR_STATUS),
    detail: z.string().optional(),
    instance: z.string().optional(),
    code: z.string().optional(),
    requestId: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({
    id: 'ProblemDetails',
    description:
      'RFC 9457 problem details. `code` names the error for programs; a 400 VALIDATION_FAILED carries `details.issues`, one `{ path, message }` per invalid field.',
    examples: [
      {
        type: 'about:blank',
        title: 'Bad Request',
        status: 400,
        code: 'VALIDATION_FAILED',
        detail: 'Request validation failed',
        instance: '/orders',
        requestId: '3f2b8c1e-0d4a-4c8e-9b1a-5e6f7a8b9c0d',
        details: { issues: [{ path: ['items', 0, 'quantity'], message: 'Too small: expected number to be >=1' }] },
      },
    ],
  });
export type ProblemDetails = z.infer<typeof ProblemDetails>;
