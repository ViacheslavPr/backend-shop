import type { CacheDeps, RedisClient } from '@orders/core';

/** Cache dependencies around a test client, with a logger that drops warnings. */
export function cacheDepsOf(redis: RedisClient): CacheDeps {
  return { redis, log: { warn: () => undefined } };
}
