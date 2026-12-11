// The `/prepare` entry does not load the generated Prisma client, which prepareTestDatabase()
// (re)generates; the `@orders/database/testing` entry would load it too early.
import { prepareTestDatabase } from '@orders/database/testing/prepare';

/** Runs once before all test files: test-DB guard + `prisma generate` + `prisma migrate deploy` on orders_test. */
export async function setup(): Promise<void> {
  await prepareTestDatabase();
}
