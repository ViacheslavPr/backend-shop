/**
 * `@orders/core/testing` — test-only infrastructure. Importing it loads packages/core/.env and points
 * DATABASE_URL at orders_test; tests use TEST_REDIS_URL (DB 15) only.
 */
export { captureRejection, prepareTestDatabase, testDatabaseUrl, testPrisma, toDbErrorInfo, truncateAll } from './db/index.ts';
export type { DbErrorInfo } from './db/index.ts';
export { configErrorMessage, readEnvExample } from './env/index.ts';
export { flushTestRedis, prepareTestRedis, testRedisUrl, waitForRedisReady } from './redis/index.ts';
export {
  UUID_V4,
  bodyOf,
  createLogSink,
  expectProblem,
  freePort,
  isLogLine,
  parseLogLines,
  startServiceProcess,
  waitForHealth,
} from './http/index.ts';
export type { LogLine, ServiceProcess } from './http/index.ts';
export type { TestEnv } from './types.ts';
