/**
 * `@orders/database/testing` — shared test-database infrastructure for every package that tests
 * against orders_test. Test-only: importing it loads packages/database/.env, runs the test-database
 * guard and redirects process.env.DATABASE_URL to TEST_DATABASE_URL.
 */
export { captureRejection, toDbErrorInfo } from './db-error.ts';
export type { DbErrorInfo } from '../types.ts';
export { prepareTestDatabase } from './prepare.ts';
export { testDatabaseUrl, testPrisma, truncateAll } from './truncate.ts';
