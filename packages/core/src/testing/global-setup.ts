// The `/prepare` entries do not load the generated Prisma client, which prepareTestDatabase()
// (re)generates; the full testing entry would load it too early.
import { prepareTestDatabase } from './db/prepare/index.ts';
import { prepareTestRedis } from './redis/prepare/index.ts';

/** Runs once before all test files: test-DB guard + `prisma generate` + `prisma migrate deploy` on orders_test, then the test-Redis (DB 15) guard. */
export async function setup(): Promise<void> {
  await prepareTestDatabase();
  await prepareTestRedis();
}
