import { z } from 'zod';
import { RedisUrl } from '@orders/core';
import { RATE_LIMIT_WINDOW_MS, baseEnvShape, parseEnv, rateLimitMaxSchema } from '@orders/core/http';
import type { PrivateAppConfig } from '../types.ts';

export type { PrivateAppConfig } from '../types.ts';

export const DEFAULT_PORT = 3001;
const MIN_API_KEY_LENGTH = 32;
// Printable ASCII without space: one character is one byte and no padding can count as entropy.
const PRINTABLE_ASCII = /^[\x21-\x7E]*$/;

// Messages never echo the value.
const ApiKeySchema = z
  .string()
  .min(MIN_API_KEY_LENGTH, { message: `must be at least ${MIN_API_KEY_LENGTH} bytes` })
  .regex(PRINTABLE_ASCII, { message: 'must contain printable ASCII only' });

/** Requests per minute per client IP: back-office services call more often than a shopper, through fewer IPs. */
export const DEFAULT_RATE_LIMIT_MAX = 300;

export const EnvSchema = z.object({
  ...baseEnvShape(DEFAULT_PORT),
  REDIS_URL: RedisUrl,
  PRIVATE_API_KEY: ApiKeySchema,
  RATE_LIMIT_MAX: rateLimitMaxSchema(DEFAULT_RATE_LIMIT_MAX),
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): PrivateAppConfig {
  const parsed = parseEnv(EnvSchema, env);
  return {
    port: parsed.PORT,
    host: parsed.HOST,
    trustProxy: parsed.TRUST_PROXY,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    apiKey: parsed.PRIVATE_API_KEY,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    slowQueryMs: parsed.SLOW_QUERY_MS,
    slowRedisMs: parsed.SLOW_REDIS_MS,
    rateLimit: { max: parsed.RATE_LIMIT_MAX, windowMs: RATE_LIMIT_WINDOW_MS },
  };
}
