import type { FastifyInstance } from 'fastify';
import { createRedisClient } from '@orders/cache';
import { flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/cache/testing';
import { createPrismaClient } from '@orders/database';
import type { PrismaClient } from '@orders/database';
import { testDatabaseUrl } from '@orders/database/testing';
import { createLogSink } from '@orders/http-kit/testing';
import type { LogLine } from '@orders/http-kit/testing';
import { createLogger } from '@orders/logger';
import { buildApp } from '../../src/app.ts';
import type { AppDeps } from '../../src/app.ts';
import { TEST_API_KEY } from './api-key.ts';

export interface TestApp {
  readonly app: FastifyInstance;
  readonly prisma: PrismaClient;
  readonly redis: ReturnType<typeof createRedisClient>;
  // Waits for the connection, then empties Redis DB 15 (FLUSHDB after the DB-index guard).
  readonly flushRedis: () => Promise<void>;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

export interface TestAppOverrides extends Partial<Pick<AppDeps, 'apiKey'>> {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
}

// Builds the app on the test database and test Redis with a log sink.
export function buildTestApp(overrides: TestAppOverrides = {}): TestApp {
  const prisma = createPrismaClient(testDatabaseUrl);
  const sink = createLogSink();
  const logger = createLogger({ service: 'private-api-test', level: 'info', destination: sink.destination });
  const redis = createRedisClient(overrides.redisUrl ?? testRedisUrl, logger);
  const app = buildApp({ prisma, logger, redis, apiKey: overrides.apiKey ?? TEST_API_KEY });
  return {
    app,
    prisma,
    redis,
    flushRedis: async () => {
      await waitForRedisReady(redis);
      await flushTestRedis(redis);
    },
    rawLines: sink.rawLines,
    logLines: sink.logLines,
    close: async () => {
      await app.close();
      await prisma.$disconnect();
      redis.disconnect();
    },
  };
}
