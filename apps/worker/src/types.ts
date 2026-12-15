import type { EventEnvelope, EventType } from '@orders/contracts';
import type { LogContext, Logger, PrismaClient, RedisClient, Tx } from '@orders/core';
import type { ProcessConfig } from '@orders/core/process';

export interface WorkerDeps {
  readonly prisma: PrismaClient;
  readonly redis: RedisClient;
  readonly logger: Logger;
}

export interface WorkerConfig extends ProcessConfig {
  readonly redisUrl: string;
  readonly pollIntervalMs: number;
  readonly batchSize: number;
  readonly maxAttempts: number;
  readonly outboxRetentionHours: number;
  readonly outboxCleanupIntervalMs: number;
}

/** What the outbox cleanup schedule receives. */
export type CleanupSettings = Pick<WorkerConfig, 'outboxRetentionHours' | 'outboxCleanupIntervalMs'>;

/** What the polling loop receives. */
export type WorkerSettings = Pick<WorkerConfig, 'pollIntervalMs' | 'batchSize' | 'maxAttempts'> & CleanupSettings;

/** Runs `callback` once after `delayMs`; the returned function cancels it if it has not run yet. */
export type TickScheduler = (callback: () => void, delayMs: number) => () => void;

/** Something that runs on its own timer chain: start() begins it (once), stop() ends it and waits for a running pass. */
export interface Schedule {
  readonly start: () => void;
  readonly stop: () => Promise<void>;
}

/** The outbox polling loop: a schedule of ticks. */
export type WorkerLoop = Schedule;

/**
 * One pass of a timer chain: gets the chain's stop signal, resolves to the delay before the next pass. It must not
 * reject: a pass handles (logs) its own failures, or stop() would rethrow them.
 */
export type TimerChainPass = (signal: AbortSignal) => Promise<number>;

/** A timer chain: start() schedules the first pass (once), stop() ends it and waits for a running pass. */
export interface TimerChain {
  readonly start: (firstDelayMs: number) => void;
  readonly stop: () => Promise<void>;
}

/** Raw outbox row: type and version are not validated yet. */
export interface OutboxRow {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly payload: unknown;
  readonly occurredAt: Date;
  readonly attempts: number;
  /** The x-request-id of the request that wrote the event; null when it was written outside a request. */
  readonly requestId: string | null;
}

export interface RawOutboxRow {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly payload: unknown;
  readonly occurred_at: Date;
  readonly attempts: number;
  readonly request_id: string | null;
}

export interface ClaimLimits {
  readonly batchSize: number;
  readonly maxAttempts: number;
}

export interface BatchResult {
  readonly claimed: number;
  readonly failed: number;
}

export interface LogEntry {
  readonly level: 'debug' | 'warn' | 'error';
  readonly fields: Readonly<Record<string, unknown>>;
  readonly message: string;
  /** The log context of the event the line is about, re-entered when the line is written after the commit. */
  readonly context: LogContext;
}

// Only outbox bookkeeping lines are held until the transaction commits: a rolled back batch is retried and must not
// log them twice. Handler notification logs are not buffered: they are at-least-once and may repeat after a rollback.
export type PendingLogs = LogEntry[];

export interface EventContext {
  readonly deps: WorkerDeps;
  readonly tx: Tx;
  readonly logs: PendingLogs;
  readonly maxAttempts: number;
}

export type EventByType = { readonly [Type in EventType]: Extract<EventEnvelope, { type: Type }> };
export type Handlers = { readonly [Type in EventType]: (deps: WorkerDeps, event: EventByType[Type]) => Promise<void> };
