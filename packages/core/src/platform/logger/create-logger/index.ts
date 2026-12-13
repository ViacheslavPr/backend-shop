import { API_KEY_HEADER } from '@orders/contracts';
import { pino } from 'pino';
import type { Logger } from 'pino';
import type { CreateLoggerOptions, LogLevel } from '../types.ts';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const DEFAULT_LEVEL: LogLevel = 'info';
// Synchronous stdout: pino's own default writes asynchronously, and a process.exit right after logging (a failed
// listen, the end of a shutdown) then reorders or drops the last lines. Accepted trade-off: a stalled stdout consumer
// now blocks the event loop instead of letting log lines pile up in memory.
const STDOUT_FD = 1;

const REDACT_PATHS = [
  'req.headers.authorization',
  `req.headers["${API_KEY_HEADER}"]`,
  '*.password',
  '*.token',
  '*.refreshToken',
  '*.accessToken',
  'password',
  'token',
  'refreshToken',
  'accessToken',
];

function isLogLevel(value: string): value is LogLevel {
  return LOG_LEVELS.some((level) => level === value);
}

function parseLogLevel(value: string): LogLevel {
  if (!isLogLevel(value)) {
    throw new Error(`Invalid LOG_LEVEL: ${value}`);
  }
  return value;
}

function resolveLevel(level: LogLevel | undefined): LogLevel {
  if (level !== undefined) {
    return level;
  }
  const fromEnv = process.env['LOG_LEVEL'];
  const isUnset = fromEnv === undefined || fromEnv === '';
  return isUnset ? DEFAULT_LEVEL : parseLogLevel(fromEnv);
}

export function createLogger(options: CreateLoggerOptions): Logger {
  return pino(
    {
      level: resolveLevel(options.level),
      base: { service: options.service },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: REDACT_PATHS,
    },
    options.destination ?? pino.destination({ dest: STDOUT_FD, sync: true }),
  );
}
