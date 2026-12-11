// The `/prepare` entry does not load the generated Prisma client, which prepareTestDatabase()
// (re)generates; the `@orders/database/testing` entry would load it too early.
import { prepareTestRedis } from '@orders/cache/testing/prepare';
import { prepareTestDatabase } from '@orders/database/testing/prepare';

/** Runs once before all test files: test-DB guard + `prisma generate` + `prisma migrate deploy` on orders_test, then the test-Redis (DB 15) guard. */
export async function setup(): Promise<void> {
  await prepareTestDatabase();
  await prepareTestRedis();
}
