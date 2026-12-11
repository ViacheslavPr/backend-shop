import { flushTestRedis, waitForRedisReady } from '@orders/cache/testing';
import type { Redis } from 'ioredis';

// Empties the test Redis (DB 15 only) once the client is connected; call it in `beforeEach` of cache-writing suites.
export async function flushRedis(redis: Redis): Promise<void> {
  await waitForRedisReady(redis);
  await flushTestRedis(redis);
}
