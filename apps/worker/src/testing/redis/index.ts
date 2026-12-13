import { flushTestRedis, waitForRedisReady } from '@orders/core/testing';
import type { RedisClient } from '@orders/core';

// Empties the test Redis (DB 15 only) once the client is connected; call it in `beforeEach` of cache-writing suites.
export async function flushRedis(redis: RedisClient): Promise<void> {
  await waitForRedisReady(redis);
  await flushTestRedis(redis);
}
