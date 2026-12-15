// Its own unit, so types.ts (LogLevel) need not import create-logger, which imports log-context, which imports types.ts.
export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
