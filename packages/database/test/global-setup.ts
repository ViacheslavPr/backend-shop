// Imported from prepare.ts directly, not from the testing entry: the entry loads the generated Prisma
// client, which `prisma generate` inside prepareTestDatabase() is about to (re)create.
import { prepareTestDatabase } from '../src/testing/prepare.ts';

/** Runs once before all test files: guard + `prisma generate` + `prisma migrate deploy` on orders_test. */
export async function setup(): Promise<void> {
  await prepareTestDatabase();
}
