import { createRedisClient } from '@orders/core';
import { testRedisUrl } from '@orders/core/testing';
import { TEST_POLL_MS, TEST_WAIT_MS, testDatabaseUrl } from '@orders/core/testing';
import { createLogSink } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { DEFAULT_BATCH_SIZE, DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS, DEFAULT_OUTBOX_RETENTION_HOURS } from '../../config/index.ts';
import type { WorkerSettings } from '../../types.ts';
import { createWorkerPrismaClient } from '../../outbox/processing/database-client/index.ts';
import type { TestWorker, TestWorkerOverrides } from '../types.ts';

/** Below DEFAULT_MAX_ATTEMPTS, so a test that exhausts an event's attempts takes fewer rounds. */
export const TEST_MAX_ATTEMPTS = 5;

// Cleanup keeps the production interval, so it never runs inside a test that does not ask for it.
const DEFAULT_SETTINGS: WorkerSettings = {
  pollIntervalMs: TEST_POLL_MS,
  batchSize: DEFAULT_BATCH_SIZE,
  maxAttempts: TEST_MAX_ATTEMPTS,
  outboxRetentionHours: DEFAULT_OUTBOX_RETENTION_HOURS,
  outboxCleanupIntervalMs: DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
};

// Wires the worker dependencies to the test database, test Redis and an in-memory log sink.
export function buildTestWorker(overrides: TestWorkerOverrides = {}): TestWorker {
  const prisma = createWorkerPrismaClient(overrides.databaseUrl ?? testDatabaseUrl, {
    transactionMaxWaitMs: TEST_WAIT_MS,
    ...(overrides.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: overrides.statementTimeoutMs }),
    ...(overrides.transactionTimeoutMs === undefined ? {} : { transactionTimeoutMs: overrides.transactionTimeoutMs }),
  });
  const sink = createLogSink();
  const logger = createLogger({ service: 'worker-test', level: 'info', destination: sink.destination });
  const redis = createRedisClient(overrides.redisUrl ?? testRedisUrl, logger);
  return {
    deps: { prisma, redis, logger },
    settings: { ...DEFAULT_SETTINGS, ...overrides.settings },
    prisma,
    redis,
    rawLines: sink.rawLines,
    logLines: sink.logLines,
    close: async () => {
      await prisma.$disconnect();
      redis.disconnect();
    },
  };
}
