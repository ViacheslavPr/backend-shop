import { z } from 'zod';
import { RedisUrl } from '@orders/core';
import {
  RATE_LIMIT_WINDOW_MS,
  baseEnvShape,
  minBytesSecretSchema,
  parseEnv,
  rateLimitMaxSchema,
} from '@orders/core/http';
import type { RateLimit } from '@orders/core/http';
import type { PublicAppConfig } from '../types.ts';

export type { PublicAppConfig } from '../types.ts';

export const DEFAULT_PORT = 3000;
// HS256 key strength depends on the encoded length, see minBytesSecretSchema.
const MIN_JWT_SECRET_BYTES = 32;

/** Requests per minute per client IP to any route the two limits below do not name. */
export const DEFAULT_RATE_LIMIT_MAX = 100;
/** Requests per minute per client IP to POST /auth/login and POST /auth/register together: slows password guessing. */
export const DEFAULT_CREDENTIALS_RATE_LIMIT_MAX = 10;
/** Requests per minute per client IP to POST /auth/refresh and POST /auth/logout together. */
export const DEFAULT_SESSION_RATE_LIMIT_MAX = 30;

export const EnvSchema = z.object({
  ...baseEnvShape(DEFAULT_PORT),
  REDIS_URL: RedisUrl,
  JWT_SECRET: minBytesSecretSchema(MIN_JWT_SECRET_BYTES),
  RATE_LIMIT_MAX: rateLimitMaxSchema(DEFAULT_RATE_LIMIT_MAX),
  RATE_LIMIT_CREDENTIALS_MAX: rateLimitMaxSchema(DEFAULT_CREDENTIALS_RATE_LIMIT_MAX),
  RATE_LIMIT_SESSION_MAX: rateLimitMaxSchema(DEFAULT_SESSION_RATE_LIMIT_MAX),
});

function perMinute(max: number): RateLimit {
  return { max, windowMs: RATE_LIMIT_WINDOW_MS };
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): PublicAppConfig {
  const parsed = parseEnv(EnvSchema, env);
  return {
    port: parsed.PORT,
    host: parsed.HOST,
    trustProxy: parsed.TRUST_PROXY,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    jwtSecret: parsed.JWT_SECRET,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    slowQueryMs: parsed.SLOW_QUERY_MS,
    slowRedisMs: parsed.SLOW_REDIS_MS,
    rateLimits: {
      global: perMinute(parsed.RATE_LIMIT_MAX),
      credentials: perMinute(parsed.RATE_LIMIT_CREDENTIALS_MAX),
      session: perMinute(parsed.RATE_LIMIT_SESSION_MAX),
    },
  };
}
