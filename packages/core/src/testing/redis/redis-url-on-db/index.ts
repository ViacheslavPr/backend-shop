import { TEST_REDIS_DB } from '../redis-guard/index.ts';
import { testRedisUrl } from '../test-env/index.ts';

/**
 * The database next to the test one: tests that need "a Redis database that is not 15" use it, never the dev
 * database 0. Covered by its users (testing/redis/flush, testing/redis/redis-guard).
 */
export const NEIGHBOUR_TEST_REDIS_DB = TEST_REDIS_DB - 1;

/** The test Redis URL (same host, port and credentials) on another database index. */
export function redisUrlOnDb(db: number): string {
  const url = new URL(testRedisUrl);
  url.pathname = `/${db}`;
  return url.toString();
}
