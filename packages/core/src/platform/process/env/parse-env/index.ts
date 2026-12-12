import type { z } from 'zod';
import { ConfigError } from '../config-error/index.ts';

function formatIssues(error: z.ZodError): string {
  const lines = error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`);
  return ['Invalid environment variables:', ...lines].join('\n');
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
