/**
 * `@orders/core/testing` — shared test-database infrastructure for every package that tests
 * against orders_test. Test-only: importing it loads packages/core/.env, runs the test-database
 * guard and redirects process.env.DATABASE_URL to TEST_DATABASE_URL.
 */
export { captureRejection, toDbErrorInfo } from './db-error/index.ts';
export type { DbErrorInfo } from '../types.ts';
export { prepareTestDatabase } from './prepare/index.ts';
export { testDatabaseUrl, testPrisma, truncateAll } from './truncate/index.ts';
export { databaseUrlOnPort, unreachableDatabaseUrl } from './unreachable-url/index.ts';
