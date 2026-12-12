// Vitest global setup of every package that tests against orders_test, as `@orders/core/testing/global-setup`.
// It goes through the `/prepare` entry: that entry loads no generated Prisma client, which prepareTestDatabase()
// (re)generates; the `@orders/core/testing` entry would load it too early.
import { prepareTestDatabase, prepareTestRedis } from './prepare.ts';

/** Runs once before all test files: test-DB guard + `prisma generate` + `prisma migrate deploy` on orders_test, then the test-Redis (DB 15) guard. */
export async function setup(): Promise<void> {
  await prepareTestDatabase();
  await prepareTestRedis();
}
