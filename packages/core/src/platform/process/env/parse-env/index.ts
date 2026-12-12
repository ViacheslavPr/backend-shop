import type { z } from 'zod';
import { ConfigError } from '../config-error/index.ts';

/** First line of every ConfigError message; one `  NAME: reason` line per invalid variable follows. */
export const INVALID_ENV_HEADER = 'Invalid environment variables:';

function formatIssues(error: z.ZodError): string {
  const lines = error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`);
  return [INVALID_ENV_HEADER, ...lines].join('\n');
}

/** Parses the environment with the given schema; every invalid variable is reported in one ConfigError. */
export function parseEnv<Schema extends z.ZodType>(
  schema: Schema,
  env: Readonly<Record<string, string | undefined>>,
): z.output<Schema> {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(formatIssues(result.error));
  }
  return result.data;
}
