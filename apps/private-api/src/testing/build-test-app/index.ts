import { createRedisClient } from '@orders/core';
import { flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import { TEST_WAIT_MS, testDatabaseUrl } from '@orders/core/testing';
import { createLogSink } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { buildApp } from '../../app.ts';
import { TEST_API_KEY } from '../api-key/index.ts';
import type { PrivateApiTestApp, PrivateApiTestAppOverrides } from '../types.ts';

// Builds the app on the test database and test Redis with a log sink, unless overridden.
export function buildTestApp(overrides: PrivateApiTestAppOverrides = {}): PrivateApiTestApp {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl, {
    transactionMaxWaitMs: TEST_WAIT_MS,
    statementTimeoutMs: overrides.statementTimeoutMs,
    transactionTimeoutMs: overrides.transactionTimeoutMs,
  });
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
