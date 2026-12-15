/**
 * `@orders/core/testing` — test-only infrastructure. Importing it loads packages/core/.env and points
 * DATABASE_URL at orders_test; tests use TEST_REDIS_URL (DB 15) only.
 */
export {
  prepareTestDatabase,
  testDatabaseUrl,
  testPrisma,
  toDbErrorInfo,
  truncateAll,
  unreachableDatabaseUrl,
} from './db/index.ts';
export type { DbErrorInfo } from './db/index.ts';
export {
  FAKE_DATABASE_URL,
  FAKE_REDIS_URL,
  LOCAL_REDIS_URL,
  compareReadmeWithSchema,
  configErrorMessage,
  envNamesOf,
  readEnvExample,
  readmeDefaults,
} from './env/index.ts';
export {
  flushTestRedis,
  keysExceptRateLimits,
  prepareTestRedis,
  testRedisUrl,
  unreachableRedisUrl,
  openTestRedis,
  waitForRedisReady,
} from './redis/index.ts';
export {
  BODY_LIMIT_BYTES,
  JSON_CONTENT,
  PROBLEM_JSON,
  ProblemIssues,
  UNAUTHORIZED_PROBLEM,
  LEVEL_DEBUG,
  LEVEL_ERROR,
  LEVEL_INFO,
  LEVEL_WARN,
  UUID_V4,
  bodyOf,
  canBind,
  compareReadmeWithRoutes,
  databaseAnswerOf,
  expectedDatabaseUnavailable,
  routeCollector,
  routeKey,
  createLogSink,
  expectProblem,
  expectUnauthorizedProblem,
  freePort,
  hasExited,
  issuePaths,
  issuePathsOf,
  isLogLine,
  killIfRunning,
  parseLogLines,
  readmeEndpoints,
  stableLogLine,
  startServiceProcess,
  waitForHealth,
} from './http/index.ts';
export type { DatabaseAnswer, DatabaseRouteRequest, LogLine, RegisteredRoute, ServiceProcess } from './http/index.ts';
export {
  TEST_CLI_TIMEOUT_MS,
  TEST_LOCK_HOLD_LIMIT_MS,
  TEST_LOCK_HELD_PAST_TRANSACTION_MS,
  TEST_POLL_MS,
  TEST_PROCESS_WAIT_MS,
  TEST_RACE_MS,
  TEST_SCALED_STATEMENT_TIMEOUT_MS,
  TEST_SCALED_TRANSACTION_TIMEOUT_MS,
  TEST_STATEMENT_TIMEOUT_MS,
  TEST_TX_TIMEOUT_MS,
  TEST_WAIT_MS,
} from './timeouts/index.ts';
// Only tests convert hours and days to seconds; production code needs just the units in @orders/core.
export { SECONDS_PER_DAY, SECONDS_PER_HOUR } from '../shared/time/index.ts';
export { createTracker } from './tracker/index.ts';
export { loggedServiceDeps, testServiceDeps } from './service-deps/index.ts';
// The message tests match a statement_timeout cancel by; production owns it.
export { STATEMENT_TIMEOUT_MESSAGE } from './db/statement-timeout/index.ts';
export { deferred } from './deferred/index.ts';
export { lockGateOf, lockWaitersBehind, waitForLockWaiters } from './lock-gate/index.ts';
export { fixedUuid } from './fixed-uuid/index.ts';
export { expectedSha256Hex } from './sha256-hex-oracle/index.ts';
export { RAW_REFRESH_TOKEN } from './raw-refresh-token/index.ts';
export { rejectionOf } from './rejection-of/index.ts';
export { ANNA, BORIS, FIXTURE_PASSWORD_HASH, insertUser } from './users/index.ts';
export { TEST_NOW } from './test-now/index.ts';
export { pollFor, waitUntil } from './wait-until/index.ts';
export { withTimeout } from './with-timeout/index.ts';
export type {
  Deferred,
  FixtureOrder,
  HistoryRowWithoutId,
  LockGate,
  OpenApiGuardOptions,
  ProductKeyRow,
  RouteAnswer,
  SeededProductRow,
  ServiceExit,
  TestEnv,
  Tracker,
  WaitUntilOptions,
} from './types.ts';
// Messages the code logs or prints, for the apps' tests to assert on: test-only, so not on the production entries.
export { CACHE_UNAVAILABLE_MESSAGE } from '../modules/catalog/index.ts';
export { JSON_CONTENT_TYPE } from '../platform/http/openapi/build-document/index.ts';
export { PROBLEM_CONTENT_TYPE, PROBLEM_TYPE } from '../platform/http/errors/problem/index.ts';
export { EXAMPLE_REQUEST_ID } from '../platform/http/openapi/problem-responses/index.ts';
export { DATABASE_UNAVAILABLE_DETAIL } from '../platform/http/errors/classify-error/index.ts';
export { SERVICE_UNAVAILABLE_CODE } from '../platform/http/errors/problem-code/index.ts';
export { INVALID_ENV_HEADER } from '../platform/process/env/parse-env/index.ts';
export { FORCED_EXIT_MESSAGE, SHUTTING_DOWN_MESSAGE } from '../platform/process/lifecycle/shutdown/index.ts';
export { insertOrder } from './order-helpers/index.ts';
export { INJECT_CLIENT_IP, TEST_PROXY_IP, TEST_UNTHROTTLED_RATE_LIMIT } from './http/rate-limit-app/index.ts';
// Tests of the apps assert the exact counters a request leaves in Redis; production owns the prefix.
export { RATE_LIMIT_KEY_PREFIX } from '../platform/http/app/rate-limit-store/index.ts';
export { GLOBAL_BUCKET, RATE_LIMIT_UNAVAILABLE_MESSAGE } from '../platform/http/app/rate-limit/index.ts';
export { RATE_LIMITED_DETAIL } from '../platform/http/errors/rate-limited-error/index.ts';
export { withProductRowLocked } from './product-row-lock/index.ts';
export { raceBehindUserDeletion } from './deletion-race/index.ts';
export { fulfilledValue } from './settlements/index.ts';
// seed() TRUNCATEs every table: only tests call it, so it is not on the runtime entry (prisma/seed.ts stays the CLI).
export { seed } from '../../prisma/seed.ts';
export type { SeedResult } from '../../prisma/types.ts';
export {
  PAGE_CURSOR_JSON,
  PAGE_LIMIT_JSON,
  TEST_ROUTE_PREFIX,
  attachOpenApiGuard,
  documentFileDrift,
  expectNoOpenApiViolations,
  openApiExampleFailures,
  openApiProblems,
  openApiSchemaGaps,
  takeOpenApiViolations,
  toOpenApiPath,
} from './openapi/index.ts';
