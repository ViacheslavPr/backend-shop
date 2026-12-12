import type { FastifyInstance } from 'fastify';
import { createRedisClient } from '@orders/core';
import { flushTestRedis, testRedisUrl, waitForRedisReady } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import { testDatabaseUrl } from '@orders/core/testing';
import { createLogSink } from '@orders/core/testing';
import type { LogLine } from '@orders/core/testing';
import { createLogger } from '@orders/core';
import { freePort } from '@orders/core/testing';
import { buildApp } from '../../app.ts';
import type { AppDeps } from '../../app.ts';

export const TEST_JWT_SECRET = 'test-secret-test-secret-test-secret-0123456789';
export const TEST_NOW = new Date('2026-12-09T10:00:00.000Z');

export interface TestApp {
  readonly app: FastifyInstance;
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
}

// Builds the app on the test database with a log sink and a fixed clock unless overridden.
export function buildTestApp(overrides: TestAppOverrides = {}): TestApp {
  const prisma = createPrismaClient(overrides.databaseUrl ?? testDatabaseUrl);
  const sink = createLogSink();
  const logger = createLogger({ service: 'public-api-test', level: 'info', destination: sink.destination });
  const redis = createRedisClient(overrides.redisUrl ?? testRedisUrl, logger);
  const app = buildApp({
    prisma,
    logger,
    redis,
    jwtSecret: overrides.jwtSecret ?? TEST_JWT_SECRET,
    now: overrides.now ?? ((): Date => TEST_NOW),
  });
  return {
    app,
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

// The test database URL with its port moved to a closed one: every query fails to connect.
export async function unreachableDatabaseUrl(): Promise<string> {
  const url = new URL(testDatabaseUrl);
  url.hostname = '127.0.0.1';
  url.port = String(await freePort());
  return url.toString();
}
