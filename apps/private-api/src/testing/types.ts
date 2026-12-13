import type { FastifyInstance } from 'fastify';
import type { PrismaClient, createRedisClient } from '@orders/core';
import type { LogLine, RegisteredRoute } from '@orders/core/testing';
import type { PrivateAppDeps } from '../types.ts';

export interface PrivateApiTestApp {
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

export interface PrivateApiTestAppOverrides extends Partial<Pick<PrivateAppDeps, 'apiKey'>> {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
  // Defaults to the test database; a closed port simulates an unreachable Postgres.
  readonly databaseUrl?: string;
  // Defaults to DATABASE_STATEMENT_TIMEOUT_MS; a short one lets a test hit the timeout quickly.
  readonly statementTimeoutMs?: number;
  // Defaults to DATABASE_TRANSACTION_TIMEOUT_MS; scaled down with statementTimeoutMs to test their ratio.
  readonly transactionTimeoutMs?: number;
}
