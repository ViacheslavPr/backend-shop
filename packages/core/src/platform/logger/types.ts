import type { DestinationStream } from 'pino';
import type { LOG_LEVELS } from './create-logger/index.ts';

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface CreateLoggerOptions {
  readonly service: string;
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
}

export interface WarnLog {
  warn(context: object, message: string): void;
}

export interface ThrottledWarnOptions {
  readonly message: string;
  readonly intervalMs: number;
  /** Milliseconds of a monotonic or wall clock; only differences are used. */
  readonly now: () => number;
}
