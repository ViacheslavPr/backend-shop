import type { FastifyInstance } from 'fastify';
import { createRedisClient } from '@orders/core';
import { flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import { TEST_WAIT_MS, testDatabaseUrl } from '@orders/core/testing';
import { createLogSink, routeCollector } from '@orders/core/testing';
import type { LogLine, RegisteredRoute } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { buildApp } from '../../app.ts';
import type { AppDeps } from '../../app.ts';
import { TEST_API_KEY } from '../api-key/index.ts';
import { attachDocumentGuard } from '../openapi-guard/index.ts';

export interface TestApp {
  readonly app: FastifyInstance;
  // Every route the app registers, from its first one on (the collector is installed before buildApp adds any).
  readonly routes: readonly RegisteredRoute[];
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
  // Defaults to the test database; a closed port simulates an unreachable Postgres.
  readonly databaseUrl?: string;
}

// Builds the app on the test database and test Redis with a log sink, unless overridden; every response is checked
// against the OpenAPI document (testing/openapi-violations asserts after each test that nothing was recorded).
export function buildTestApp(overrides: TestAppOverrides = {}): TestApp {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl, { transactionMaxWaitMs: TEST_WAIT_MS });
  const sink = createLogSink();
  const logger = createLogger({ service: 'private-api-test', level: 'info', destination: sink.destination });
  const redis = createRedisClient(overrides.redisUrl ?? testRedisUrl, logger);
  const collector = routeCollector();
  const app = buildApp({ onRoute: collector.onRoute, prisma, logger, redis, apiKey: overrides.apiKey ?? TEST_API_KEY });
  attachDocumentGuard(app);
  return {
    app,
    routes: collector.routes,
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
