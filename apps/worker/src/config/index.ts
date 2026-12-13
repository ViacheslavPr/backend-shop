import { z } from 'zod';
import { HOURS_PER_DAY, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE, RedisUrl } from '@orders/core';
import { boundedIntegerSchema, parseEnv, processEnvShape } from '@orders/core/process';
import type { WorkerConfig } from '../types.ts';

export type { WorkerConfig, WorkerSettings } from '../types.ts';

export const DEFAULT_POLL_INTERVAL_MS = 1000;
const MIN_POLL_INTERVAL_MS = 10;
export const MAX_POLL_INTERVAL_MS = 60_000;
export const DEFAULT_BATCH_SIZE = 50;
const MIN_BATCH_SIZE = 1;
// MAX_BATCH_SIZE events x the Redis command timeout must stay under BATCH_TRANSACTION_TIMEOUT_MS.
export const MAX_BATCH_SIZE = 100;
// Nine pauses of 2, 4, ... 512 s (mark-event): a failing event stays alive about 17 minutes, so a short Redis
// outage no longer kills it.
export const DEFAULT_MAX_ATTEMPTS = 10;
// Longer than BATCH_TRANSACTION_TIMEOUT_MS, so a graceful stop lets the batch in flight finish.
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 35_000;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 100;
const MIN_OUTBOX_RETENTION_HOURS = 1;
// One week of processed events stays for inspection and replay.
const DEFAULT_OUTBOX_RETENTION_DAYS = 7;
export const DEFAULT_OUTBOX_RETENTION_HOURS = DEFAULT_OUTBOX_RETENTION_DAYS * HOURS_PER_DAY;
const MAX_OUTBOX_RETENTION_DAYS = 365;
export const MAX_OUTBOX_RETENTION_HOURS = MAX_OUTBOX_RETENTION_DAYS * HOURS_PER_DAY;
const MIN_OUTBOX_CLEANUP_INTERVAL_MS = MS_PER_MINUTE;
export const DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS = MS_PER_HOUR;
const MAX_OUTBOX_CLEANUP_INTERVAL_MS = MS_PER_DAY;

// Exported for the README seam test (packages/core/src/seams/service-readmes), which checks every name is documented.
export const EnvSchema = z.object({
  ...processEnvShape(DEFAULT_SHUTDOWN_TIMEOUT_MS),
  REDIS_URL: RedisUrl,
  POLL_INTERVAL_MS: boundedIntegerSchema(MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS).default(DEFAULT_POLL_INTERVAL_MS),
  BATCH_SIZE: boundedIntegerSchema(MIN_BATCH_SIZE, MAX_BATCH_SIZE).default(DEFAULT_BATCH_SIZE),
  MAX_ATTEMPTS: boundedIntegerSchema(MIN_MAX_ATTEMPTS, MAX_MAX_ATTEMPTS).default(DEFAULT_MAX_ATTEMPTS),
  OUTBOX_RETENTION_HOURS: boundedIntegerSchema(MIN_OUTBOX_RETENTION_HOURS, MAX_OUTBOX_RETENTION_HOURS).default(
    DEFAULT_OUTBOX_RETENTION_HOURS,
  ),
  OUTBOX_CLEANUP_INTERVAL_MS: boundedIntegerSchema(MIN_OUTBOX_CLEANUP_INTERVAL_MS, MAX_OUTBOX_CLEANUP_INTERVAL_MS).default(
    DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
  ),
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
    outboxRetentionHours: parsed.OUTBOX_RETENTION_HOURS,
    outboxCleanupIntervalMs: parsed.OUTBOX_CLEANUP_INTERVAL_MS,
  };
}
