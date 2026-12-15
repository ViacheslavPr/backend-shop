import type { DestinationStream } from 'pino';
import type { LOG_LEVELS } from './log-levels/index.ts';

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface CreateLoggerOptions {
  readonly service: string;
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
}

/**
 * What every log line written inside a unit of work carries: the request being served (HTTP) or the request that
 * wrote the event being processed (worker), and that event's id. Only the fields that are set appear on a line.
 */
export interface LogContext {
  readonly requestId?: string;
  readonly eventId?: string;
}

/** What timing a long operation needs of a logger: its debug lines. */
export interface DebugLog {
  debug(context: object, message: string): void;
}

/** The logger a service with start/finish lines takes next to its database client. */
export interface LogDeps {
  readonly logger: DebugLog;
}

/** What a timed operation is called in its start and finish lines, and the ids that say which one it was. */
export interface OperationFields {
  readonly operation: string;
  readonly [field: string]: string | number;
}

/** How a timed operation ended, in its finish line. */
export type OperationOutcome = 'success' | 'failure';

/** Milliseconds since the timer started, rounded. */
export type ElapsedMs = () => number;

/** What a warn-only consumer needs of a logger (throttled warnings, slow-operation hooks). */
export interface WarnLog {
  warn(context: object, message: string): void;
}

export interface ThrottledWarnOptions {
  readonly message: string;
  readonly intervalMs: number;
  /** Milliseconds of a monotonic or wall clock; only differences are used. */
  readonly now: () => number;
}

/** Where slow operations are reported, and from how many milliseconds on an operation counts as slow. */
export interface SlowOperationLogging {
  readonly log: WarnLog;
  readonly thresholdMs: number;
}
