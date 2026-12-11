import { createRedisClient } from '@orders/cache';
import { testRedisUrl } from '@orders/cache/testing';
import { createPrismaClient } from '@orders/database';
import type { PrismaClient } from '@orders/database';
import { testDatabaseUrl } from '@orders/database/testing';
import { createLogSink } from '@orders/http-kit/testing';
import type { LogLine } from '@orders/http-kit/testing';
import { createLogger } from '@orders/logger';
import type { Logger } from '@orders/logger';
import type { WorkerSettings } from '../../src/types.ts';

const DEFAULT_SETTINGS: WorkerSettings = { pollIntervalMs: 20, batchSize: 50, maxAttempts: 5 };

export interface TestWorkerOverrides {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
  // Defaults to the test database (orders_test); a closed port simulates an unavailable Postgres.
  readonly databaseUrl?: string;
  readonly settings?: Partial<WorkerSettings>;
}

export interface TestWorker {
  readonly deps: {
    readonly prisma: PrismaClient;
    readonly redis: ReturnType<typeof createRedisClient>;
    readonly logger: Logger;
  };
  readonly settings: WorkerSettings;
  readonly prisma: PrismaClient;
  readonly redis: ReturnType<typeof createRedisClient>;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

// Wires the worker dependencies to the test database, test Redis and an in-memory log sink.
export function buildTestWorker(overrides: TestWorkerOverrides = {}): TestWorker {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl);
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
