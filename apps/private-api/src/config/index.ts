import { z } from 'zod';
import { RedisUrl } from '@orders/core';
import { baseEnvShape, parseEnv } from '@orders/core/http';
import type { AppConfig } from '../types.ts';

export type { AppConfig } from '../types.ts';

const DEFAULT_PORT = 3001;
const MIN_API_KEY_LENGTH = 32;
// Printable ASCII without space: one character is one byte and no padding can count as entropy.
const PRINTABLE_ASCII = /^[\x21-\x7E]*$/;

// Messages never echo the value.
const ApiKeySchema = z
  .string()
  .min(MIN_API_KEY_LENGTH, { message: `must be at least ${MIN_API_KEY_LENGTH} bytes` })
  .regex(PRINTABLE_ASCII, { message: 'must contain printable ASCII only' });

// Exported for the README seam test (packages/core/src/seams/service-readmes), which checks every name is documented.
export const EnvSchema = z.object({
  ...baseEnvShape(DEFAULT_PORT),
  REDIS_URL: RedisUrl,
  PRIVATE_API_KEY: ApiKeySchema,
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const { PORT, HOST, DATABASE_URL, REDIS_URL, PRIVATE_API_KEY, LOG_LEVEL, SHUTDOWN_TIMEOUT_MS } = parseEnv(
    EnvSchema,
    env,
  );
  return {
    port: PORT,
    host: HOST,
    databaseUrl: DATABASE_URL,
    redisUrl: REDIS_URL,
    apiKey: PRIVATE_API_KEY,
    logLevel: LOG_LEVEL,
    shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
  };
}
