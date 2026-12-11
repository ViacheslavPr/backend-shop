/**
 * `@orders/cache/testing` — test-Redis infrastructure. Test-only: importing it loads packages/cache/.env.
 * Tests use TEST_REDIS_URL (database 15) only.
 */
export { flushTestRedis } from './flush.ts';
export { prepareTestRedis } from './prepare.ts';
export { testRedisUrl } from './test-env.ts';
export { waitForRedisReady } from './wait-for-redis-ready.ts';
