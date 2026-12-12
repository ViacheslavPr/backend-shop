import type { Redis } from 'ioredis';
import { assertConnectedToDb, TEST_REDIS_DB } from '../redis-guard/index.ts';

/** Empties the test database only (FLUSHDB, never FLUSHALL), after proving the connection is on DB 15. */
export async function flushTestRedis(redis: Redis): Promise<void> {
  await assertConnectedToDb(redis, TEST_REDIS_DB);
  await redis.flushdb();
}
