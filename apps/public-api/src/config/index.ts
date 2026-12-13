import { z } from 'zod';
import { RedisUrl } from '@orders/core';
import { baseEnvShape, minBytesSecretSchema, parseEnv } from '@orders/core/http';
import type { PublicAppConfig } from '../types.ts';

export type { PublicAppConfig } from '../types.ts';

export const DEFAULT_PORT = 3000;
// HS256 key strength depends on the encoded length, see minBytesSecretSchema.
const MIN_JWT_SECRET_BYTES = 32;

export const EnvSchema = z.object({
  ...baseEnvShape(DEFAULT_PORT),
  REDIS_URL: RedisUrl,
  JWT_SECRET: minBytesSecretSchema(MIN_JWT_SECRET_BYTES),
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): PublicAppConfig {
  const { PORT, HOST, DATABASE_URL, REDIS_URL, JWT_SECRET, LOG_LEVEL, SHUTDOWN_TIMEOUT_MS } = parseEnv(EnvSchema, env);
  return {
    port: PORT,
    host: HOST,
    databaseUrl: DATABASE_URL,
    redisUrl: REDIS_URL,
    jwtSecret: JWT_SECRET,
    logLevel: LOG_LEVEL,
    shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
  };
}
