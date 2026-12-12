import type { DestinationStream } from 'pino';
import type { LOG_LEVELS } from './create-logger/index.ts';

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface CreateLoggerOptions {
  readonly service: string;
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
}
