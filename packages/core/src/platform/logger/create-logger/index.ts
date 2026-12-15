import { API_KEY_HEADER } from '@orders/contracts';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { currentLogContext } from '../log-context/index.ts';
import { LOG_LEVELS } from '../log-levels/index.ts';
import type { CreateLoggerOptions, LogContext, LogLevel } from '../types.ts';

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

/**
 * A new object with the ambient context's fields (requestId, eventId) the logger does not bind itself. Fastify's request
 * logger already binds requestId: adding it again would write the key twice on one JSON line. Always a fresh object:
 * pino merges each line's fields into what the mixin returns.
 */
function contextFieldsNotBoundBy(logger: Logger): LogContext {
  const context = currentLogContext();
  if (Object.keys(context).length === 0) {
    return {};
  }
  const bound = logger.bindings();
  return Object.fromEntries(Object.entries(context).filter(([field]) => !Object.hasOwn(bound, field)));
}

/** Every line written inside a log context (runWithLogContext) carries its fields, whichever logger writes it. */
export function createLogger(options: CreateLoggerOptions): Logger {
  return pino(
    {
      level: resolveLevel(options.level),
      base: { service: options.service },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: REDACT_PATHS,
      mixin: (_line, _level, logger) => contextFieldsNotBoundBy(logger),
    },
    options.destination ?? pino.destination({ dest: STDOUT_FD, sync: true }),
  );
}
