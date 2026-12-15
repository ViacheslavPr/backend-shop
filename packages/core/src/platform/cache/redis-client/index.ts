import { AsyncResource } from 'node:async_hooks';
import { Redis } from 'ioredis';
import { toLoggableError } from '../loggable-error/index.ts';
import type { CacheLog } from '../types.ts';

export const REDIS_COMMAND_TIMEOUT_MS = 200;
export const REDIS_CONNECT_TIMEOUT_MS = 1000;
export const REDIS_RECONNECT_STEP_MS = 200;
export const REDIS_RECONNECT_MAX_DELAY_MS = 2000;

function reconnectDelayMs(attempt: number): number {
  return Math.min(attempt * REDIS_RECONNECT_STEP_MS, REDIS_RECONNECT_MAX_DELAY_MS);
}

/**
 * A fail-fast client: a cache must never slow a request down, so commands are not queued while
 * disconnected, not retried, and time out quickly; callers fall back to the database.
 */
export function createRedisClient(url: string, log: CacheLog): Redis {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    retryStrategy: reconnectDelayMs,
  });
  // Without an 'error' listener ioredis prints every reconnect failure to the console. Bound to the context the client
  // is created in (none): a reconnect a request's command set off would otherwise log under that request's id.
  redis.on(
    'error',
    AsyncResource.bind((error: Error) => log.warn({ err: toLoggableError(error) }, 'redis connection error')),
  );
  return redis;
}
