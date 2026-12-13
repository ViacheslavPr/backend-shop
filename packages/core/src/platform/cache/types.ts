import type { Redis } from 'ioredis';

/**
 * What may be logged about a Redis error. ioredis errors carry `command`/`args`, which would leak cached
 * values into the logs; only the name, message and (for socket errors such as ECONNREFUSED) the code are kept.
 */
export interface LoggableError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
}

export interface CacheLog {
  warn(context: object, message: string): void;
}

/** The Redis client of every service and test: what createRedisClient and openTestRedis return. */
export type RedisClient = Redis;

export interface CacheDeps {
  readonly redis: RedisClient;
  readonly log: CacheLog;
}
