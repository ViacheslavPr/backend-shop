import { createRedisClient } from '@orders/core';
import { TEST_NOW, TEST_UNTHROTTLED_RATE_LIMIT, flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import { TEST_WAIT_MS, testDatabaseUrl } from '@orders/core/testing';
import { createLogSink, routeCollector } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { buildApp } from '../../app.ts';
import { attachDocumentGuard } from '../openapi-guard/index.ts';
import type { PublicRateLimits } from '../../types.ts';
import type { PublicApiTestApp, PublicApiTestAppOverrides } from '../types.ts';

export const TEST_JWT_SECRET = 'test-secret-test-secret-test-secret-0123456789';
/** A valid secret that is not TEST_JWT_SECRET: a token signed with it must be refused. */
export const OTHER_SECRET = 'another-secret-another-secret-another-0123456789';
/** Rate limits of every test app unless a test sets its own: high, so only the rate-limit tests are ever throttled. */
export const UNTHROTTLED_RATE_LIMITS: PublicRateLimits = {
  global: TEST_UNTHROTTLED_RATE_LIMIT,
  credentials: TEST_UNTHROTTLED_RATE_LIMIT,
  session: TEST_UNTHROTTLED_RATE_LIMIT,
};
// Re-exported so the app's tests keep one import for the test clock.
export { TEST_NOW };

// Builds the app on the test database with a log sink and a fixed clock unless overridden; every response is checked
// against the OpenAPI document (testing/openapi-violations asserts after each test that nothing was recorded).
export function buildTestApp(overrides: PublicApiTestAppOverrides = {}): PublicApiTestApp {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl, {
    transactionMaxWaitMs: TEST_WAIT_MS,
    statementTimeoutMs: overrides.statementTimeoutMs,
    transactionTimeoutMs: overrides.transactionTimeoutMs,
  });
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
    rateLimits: overrides.rateLimits ?? UNTHROTTLED_RATE_LIMITS,
    trustProxy: overrides.trustProxy ?? [],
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
