import { z } from 'zod';
import { RedisUrl } from '@orders/core';
import { boundedIntegerSchema, parseEnv, processEnvShape } from '@orders/core/process';
import type { WorkerConfig } from '../types.ts';

export type { WorkerConfig, WorkerSettings } from '../types.ts';

const DEFAULT_POLL_INTERVAL_MS = 1000;
const MIN_POLL_INTERVAL_MS = 10;
export const MAX_POLL_INTERVAL_MS = 60_000;
const DEFAULT_BATCH_SIZE = 50;
const MIN_BATCH_SIZE = 1;
// MAX_BATCH_SIZE events x the Redis command timeout must stay under BATCH_TRANSACTION_TIMEOUT_MS.
export const MAX_BATCH_SIZE = 100;
const DEFAULT_MAX_ATTEMPTS = 5;
// Longer than BATCH_TRANSACTION_TIMEOUT_MS, so a graceful stop lets the batch in flight finish.
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 35_000;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 100;

const EnvSchema = z.object({
  ...processEnvShape(DEFAULT_SHUTDOWN_TIMEOUT_MS),
  REDIS_URL: RedisUrl,
  POLL_INTERVAL_MS: boundedIntegerSchema(MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS).default(DEFAULT_POLL_INTERVAL_MS),
  BATCH_SIZE: boundedIntegerSchema(MIN_BATCH_SIZE, MAX_BATCH_SIZE).default(DEFAULT_BATCH_SIZE),
  MAX_ATTEMPTS: boundedIntegerSchema(MIN_MAX_ATTEMPTS, MAX_MAX_ATTEMPTS).default(DEFAULT_MAX_ATTEMPTS),
});

export function loadConfig(env: Readonly<Record<string, string | undefined>>): WorkerConfig {
  const parsed = parseEnv(EnvSchema, env);
  return {
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    pollIntervalMs: parsed.POLL_INTERVAL_MS,
    batchSize: parsed.BATCH_SIZE,
    maxAttempts: parsed.MAX_ATTEMPTS,
  };
}
