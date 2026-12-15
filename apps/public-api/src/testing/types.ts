import type { FastifyInstance } from 'fastify';
import type { PrismaClient, RedisClient } from '@orders/core';
import type { LogLine, RegisteredRoute } from '@orders/core/testing';
import type { PublicAppDeps, PublicRateLimits, TokenCheckDeps } from '../types.ts';

export interface AuthedUser {
  readonly id: number;
  readonly email: string;
  readonly accessToken: string;
}

/** A named way to send (or omit) the Authorization header: a test case of a request that must be refused. */
export interface AuthorizationCase {
  readonly name: string;
  readonly authorization: () => Promise<string | undefined>;
}

/** Row counts of every table a POST /orders writes: a write that is refused leaves them unchanged. */
export interface OrderWriteCounts {
  readonly orders: number;
  readonly items: number;
  readonly history: number;
  readonly events: number;
}

/** {@link OrderWriteCounts} plus the users table, for requests that might also touch a user. */
export interface OrderAndUserWriteCounts extends OrderWriteCounts {
  readonly users: number;
}

export interface PublicApiTestApp {
  readonly app: FastifyInstance;
  // Every route the app registers, from its first one on (the collector is installed before buildApp adds any).
  readonly routes: readonly RegisteredRoute[];
  readonly prisma: PrismaClient;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  // The cache client the app was built with (fail-fast: commands fail until it is 'ready').
  readonly redis: RedisClient;
  // Resolves once the cache client is connected; rejects after 5 s.
  readonly redisReady: () => Promise<void>;
  // Waits for the connection, then empties Redis DB 15 (FLUSHDB after the DB-index guard).
  readonly flushRedis: () => Promise<void>;
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

export interface PublicApiTestAppOverrides extends Partial<TokenCheckDeps> {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
  // Defaults to the test database; a closed port simulates an unreachable Postgres.
  readonly databaseUrl?: string;
  // Routes the test registers itself (`GET /__test/me`): the OpenAPI guard leaves them out.
  readonly testRoutes?: readonly string[];
  // Defaults to DATABASE_STATEMENT_TIMEOUT_MS; a short one lets a test hit the timeout quickly.
  readonly statementTimeoutMs?: number;
  // Defaults to DATABASE_TRANSACTION_TIMEOUT_MS; scaled down with statementTimeoutMs to test their ratio.
  readonly transactionTimeoutMs?: number;
  // Defaults to UNTHROTTLED_RATE_LIMITS; the rate-limit tests set small ones.
  readonly rateLimits?: PublicRateLimits;
  // Defaults to [] (no proxy trusted), as in production.
  readonly trustProxy?: readonly string[];
}
