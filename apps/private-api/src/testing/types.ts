import type { FastifyInstance } from 'fastify';
import type { PrismaClient, RedisClient } from '@orders/core';
import type { LogLine, RegisteredRoute } from '@orders/core/testing';
import type { ProductDto } from '@orders/contracts';
import type { PrivateAppDeps } from '../types.ts';

/** Two products cached the way public-api caches them, before the write under test. */
export interface CachedCatalog {
  readonly a: ProductDto;
  readonly b: ProductDto;
  /** The value stored under each product key and the list key. */
  readonly entries: Record<string, string>;
}

export interface PrivateApiTestApp {
  readonly app: FastifyInstance;
  // Every route the app registers, from its first one on (the collector is installed before buildApp adds any).
  readonly routes: readonly RegisteredRoute[];
  readonly prisma: PrismaClient;
  readonly redis: RedisClient;
  // Waits for the connection, then empties Redis DB 15 (FLUSHDB after the DB-index guard).
  readonly flushRedis: () => Promise<void>;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

export interface PrivateApiTestAppOverrides extends Partial<
  Pick<PrivateAppDeps, 'apiKey' | 'rateLimit' | 'trustProxy'>
> {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
  // Defaults to the test database; a closed port simulates an unreachable Postgres.
  readonly databaseUrl?: string;
  // Defaults to DATABASE_STATEMENT_TIMEOUT_MS; a short one lets a test hit the timeout quickly.
  readonly statementTimeoutMs?: number;
  // Defaults to DATABASE_TRANSACTION_TIMEOUT_MS; scaled down with statementTimeoutMs to test their ratio.
  readonly transactionTimeoutMs?: number;
}
