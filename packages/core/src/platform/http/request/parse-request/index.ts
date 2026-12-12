import type { z } from 'zod';
import { RequestValidationError } from '../../errors/request-validation-error/index.ts';

export function parseRequest<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new RequestValidationError(result.error.issues.map(({ path, message }) => ({ path, message })));
  }
  return result.data;
}
