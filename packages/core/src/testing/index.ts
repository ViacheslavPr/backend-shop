/**
 * `@orders/core/testing` — test-only infrastructure. Importing it loads packages/core/.env and points
 * DATABASE_URL at orders_test; tests use TEST_REDIS_URL (DB 15) only.
 */
export {
  captureRejection,
  prepareTestDatabase,
  testDatabaseUrl,
  testPrisma,
  toDbErrorInfo,
  truncateAll,
  unreachableDatabaseUrl,
} from './db/index.ts';
export type { DbErrorInfo } from './db/index.ts';
export { configErrorMessage, readEnvExample } from './env/index.ts';
export {
  flushTestRedis,
  prepareTestRedis,
  testRedisUrl,
  unreachableRedisUrl,
  waitForRedisReady,
} from './redis/index.ts';
export {
  BODY_LIMIT_BYTES,
  LEVEL_ERROR,
  LEVEL_INFO,
  LEVEL_WARN,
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
export {
  TEST_CLI_TIMEOUT_MS,
  TEST_POLL_MS,
  TEST_PROCESS_WAIT_MS,
  TEST_RACE_MS,
  TEST_TX_TIMEOUT_MS,
  TEST_WAIT_MS,
} from './timeouts/index.ts';
// Only tests convert hours and days to seconds; production code needs just the units in @orders/core.
export { SECONDS_PER_DAY, SECONDS_PER_HOUR } from '../shared/time/index.ts';
export type { TestEnv } from './types.ts';
