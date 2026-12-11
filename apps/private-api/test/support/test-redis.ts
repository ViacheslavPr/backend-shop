import { createRedisClient } from '@orders/cache';
import type { CacheDeps } from '@orders/cache';
import { testRedisUrl, waitForRedisReady } from '@orders/cache/testing';

type RedisClient = ReturnType<typeof createRedisClient>;

// An independent connection to the test Redis (DB 15) for priming and inspecting the cache.
export async function openTestRedis(): Promise<RedisClient> {
  const redis = createRedisClient(testRedisUrl, { warn: () => undefined });
  try {
    await waitForRedisReady(redis);
  } catch (error: unknown) {
    redis.disconnect();
    throw error;
  }
  return redis;
}

export function cacheDepsOf(redis: RedisClient): CacheDeps {
  return { redis, log: { warn: () => undefined } };
}
