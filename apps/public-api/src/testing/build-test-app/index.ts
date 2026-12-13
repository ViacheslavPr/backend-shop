import type { FastifyInstance } from 'fastify';
import { createRedisClient } from '@orders/core';
import { TEST_NOW, flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import { TEST_WAIT_MS, testDatabaseUrl } from '@orders/core/testing';
import { createLogSink, routeCollector } from '@orders/core/testing';
import type { LogLine, RegisteredRoute } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { buildApp } from '../../app.ts';
import type { AppDeps } from '../../app.ts';
import { attachDocumentGuard } from '../openapi-guard/index.ts';

export const TEST_JWT_SECRET = 'test-secret-test-secret-test-secret-0123456789';
/** A valid secret that is not TEST_JWT_SECRET: a token signed with it must be refused. */
export const OTHER_SECRET = 'another-secret-another-secret-another-0123456789';
// Re-exported so the app's tests keep one import for the test clock.
export { TEST_NOW };

export interface TestApp {
  readonly app: FastifyInstance;
  // Every route the app registers, from its first one on (the collector is installed before buildApp adds any).
  readonly routes: readonly RegisteredRoute[];
  readonly prisma: PrismaClient;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  // The cache client the app was built with (fail-fast: commands fail until it is 'ready').
  readonly redis: ReturnType<typeof createRedisClient>;
  // Resolves once the cache client is connected; rejects after 5 s.
  readonly redisReady: () => Promise<void>;
  // Waits for the connection, then empties Redis DB 15 (FLUSHDB after the DB-index guard).
  readonly flushRedis: () => Promise<void>;
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

export interface TestAppOverrides extends Partial<Pick<AppDeps, 'jwtSecret' | 'now'>> {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
  // Defaults to the test database; a closed port simulates an unreachable Postgres.
  readonly databaseUrl?: string;
  // Routes the test registers itself (`GET /__test/me`): the OpenAPI guard leaves them out.
  readonly testRoutes?: readonly string[];
}

// Builds the app on the test database with a log sink and a fixed clock unless overridden; every response is checked
// against the OpenAPI document (testing/openapi-violations asserts after each test that nothing was recorded).
export function buildTestApp(overrides: TestAppOverrides = {}): TestApp {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl, { transactionMaxWaitMs: TEST_WAIT_MS });
  const sink = createLogSink();
  const logger = createLogger({ service: 'public-api-test', level: 'info', destination: sink.destination });
  const redis = createRedisClient(overrides.redisUrl ?? testRedisUrl, logger);
  const collector = routeCollector();
  const app = buildApp({
    onRoute: collector.onRoute,
    prisma,
    logger,
    redis,
    jwtSecret: overrides.jwtSecret ?? TEST_JWT_SECRET,
    now: overrides.now ?? ((): Date => TEST_NOW),
  });
  attachDocumentGuard(app, overrides.testRoutes);
  return {
    app,
    routes: collector.routes,
    prisma,
    redis,
    redisReady: () => waitForRedisReady(redis),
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
