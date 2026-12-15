import type { LogLevel, Prisma, PrismaClient, RedisClient } from '@orders/core';
import type { LockGate, LogLine } from '@orders/core/testing';
import type { TickScheduler, WorkerDeps, WorkerSettings } from '../types.ts';

export interface TestWorkerOverrides {
  // Defaults to the test Redis (DB 15); a closed port simulates an unavailable cache.
  readonly redisUrl?: string;
  // Defaults to the test database (orders_test); a closed port simulates an unavailable Postgres.
  readonly databaseUrl?: string;
  readonly settings?: Partial<WorkerSettings>;
  // Default to the worker's own pair (WORKER_STATEMENT_TIMEOUT_MS, BATCH_TRANSACTION_TIMEOUT_MS); a test scales them down.
  readonly statementTimeoutMs?: number;
  readonly transactionTimeoutMs?: number;
  // Defaults to info; a test of the debug lines asks for debug.
  readonly logLevel?: LogLevel;
}

export interface TestWorker {
  readonly deps: WorkerDeps;
  readonly settings: WorkerSettings;
  readonly prisma: PrismaClient;
  readonly redis: RedisClient;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

export interface ScheduledTick {
  readonly delayMs: number;
  readonly run: () => void;
  readonly isCancelled: () => boolean;
}

export interface ManualScheduler {
  readonly schedule: TickScheduler;
  /** Every tick scheduled so far, oldest first; nothing runs until a test runs it. */
  readonly scheduled: readonly ScheduledTick[];
  /** Runs the latest scheduled tick `count` times in turn and returns the delay the loop asked for after each. */
  readonly runTicks: (count: number) => Promise<number[]>;
}

export interface OutboxLock {
  /** The transaction holding the lock: only queries blocked behind it are counted. */
  readonly gate: LockGate;
  readonly release: () => Promise<void>;
}

export interface OutboxRowSnapshot {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly payload: Prisma.JsonValue;
  readonly occurredAt: Date;
  readonly processedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly requestId: string | null;
}

export interface RawEventInput {
  readonly id?: string;
  readonly type: string;
  readonly version?: number;
  readonly payload: Prisma.InputJsonValue;
  readonly occurredAt?: Date;
  readonly attempts?: number;
  // The x-request-id of the request that wrote the event; absent: written outside a request (NULL).
  readonly requestId?: string;
}
