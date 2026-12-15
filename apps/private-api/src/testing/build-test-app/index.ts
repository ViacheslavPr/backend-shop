import { createRedisClient } from '@orders/core';
import { TEST_UNTHROTTLED_RATE_LIMIT, flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import { TEST_WAIT_MS, testDatabaseUrl } from '@orders/core/testing';
import { createLogSink, routeCollector } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { buildApp } from '../../app.ts';
import { TEST_API_KEY } from '../api-key/index.ts';
import { attachDocumentGuard } from '../openapi-guard/index.ts';
import type { PrivateApiTestApp, PrivateApiTestAppOverrides } from '../types.ts';

// Builds the app on the test database and test Redis with a log sink, unless overridden; every response is checked
// against the OpenAPI document (testing/openapi-violations asserts after each test that nothing was recorded).
export function buildTestApp(overrides: PrivateApiTestAppOverrides = {}): PrivateApiTestApp {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl, {
    transactionMaxWaitMs: TEST_WAIT_MS,
    statementTimeoutMs: overrides.statementTimeoutMs,
    transactionTimeoutMs: overrides.transactionTimeoutMs,
  });
  const sink = createLogSink();
  const logger = createLogger({ service: 'private-api-test', level: 'info', destination: sink.destination });
  const redis = createRedisClient(overrides.redisUrl ?? testRedisUrl, logger);
  const collector = routeCollector();
  const app = buildApp({
    onRoute: collector.onRoute,
    prisma,
    logger,
    redis,
    apiKey: overrides.apiKey ?? TEST_API_KEY,
    // High unless a test sets its own: only the rate-limit tests are ever throttled.
    rateLimit: overrides.rateLimit ?? TEST_UNTHROTTLED_RATE_LIMIT,
    trustProxy: overrides.trustProxy ?? [],
  });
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
