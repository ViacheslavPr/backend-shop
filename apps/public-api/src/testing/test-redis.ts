import { createRedisClient } from '@orders/core';
import { testRedisUrl, waitForRedisReady } from '@orders/core/testing';

type RedisClient = ReturnType<typeof createRedisClient>;

// An independent connection to the test Redis (DB 15) for inspecting what the app stored.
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
