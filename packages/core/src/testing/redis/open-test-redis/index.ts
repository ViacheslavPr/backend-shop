import type { Redis } from 'ioredis';
import { createRedisClient } from '../../../platform/cache/redis-client/index.ts';
import { testRedisUrl } from '../test-env/index.ts';
import { waitForRedisReady } from '../wait-for-redis-ready/index.ts';

/** An independent, ready connection to the test Redis (DB 15) for priming and inspecting what an app stored. */
export async function openTestRedis(): Promise<Redis> {
  const redis = createRedisClient(testRedisUrl, { warn: () => undefined });
  try {
    await waitForRedisReady(redis);
  } catch (error: unknown) {
    redis.disconnect();
    throw error;
  }
  return redis;
}
