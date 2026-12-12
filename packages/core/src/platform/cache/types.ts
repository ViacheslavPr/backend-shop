import type { Redis } from 'ioredis';
import type { z } from 'zod';

/**
 * What may be logged about a Redis error. ioredis errors carry `command`/`args`, which would leak cached
 * values into the logs; only the name, message and (for socket errors such as ECONNREFUSED) the code are kept.
 */
export interface LoggableError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
}

export interface ReadThroughSpec<T> {
  readonly key: string;
  readonly schema: z.ZodType<T>;
  readonly ttlSeconds: number;
  readonly load: () => Promise<T>;
}

export type Decoded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

export interface Snapshot {
  readonly generation: string;
  readonly entry: string | null;
}

export interface PendingWrite<T> {
  readonly generation: string;
  readonly value: T;
}

export interface CacheLog {
  warn(context: object, message: string): void;
}

export interface CacheDeps {
  readonly redis: Redis;
  readonly log: CacheLog;
}
