import type { CacheDeps } from '@orders/core';
import type { openTestRedis } from '@orders/core/testing';

/** Cache dependencies around a test client, with a logger that drops warnings. */
export function cacheDepsOf(redis: Awaited<ReturnType<typeof openTestRedis>>): CacheDeps {
  return { redis, log: { warn: () => undefined } };
}
