import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { createPrismaClient } from '../../../platform/db/create-prisma-client/index.ts';
import { assertConnectedTo, resolveTestDatabaseName } from '../db-guard/index.ts';
import { devDatabaseUrl, requireEnv } from '../test-env/index.ts';
import { TEST_WAIT_MS } from '../../timeouts/index.ts';

/** Connection string of the test database. Tests never use DATABASE_URL (dev DB). */
export const testDatabaseUrl: string = requireEnv('TEST_DATABASE_URL');

// Checked before DATABASE_URL is overridden below: name must end with `_test` and differ from the dev DB.
const testDatabaseName = resolveTestDatabaseName(testDatabaseUrl, devDatabaseUrl());

// Any client created with the default connection string inside tests also points at the test DB.
process.env['DATABASE_URL'] = testDatabaseUrl;

/**
 * A transaction in a race test sometimes waits over 2 s for its connection on a loaded Docker host
 * (P2028, found in F15). Production keeps Prisma's default; tests wait up to TEST_WAIT_MS so that stall is not a failure.
 */
export const testPrisma: PrismaClient = createPrismaClient(testDatabaseUrl, {
  transactionMaxWaitMs: TEST_WAIT_MS,
});

let liveDatabaseVerified: Promise<void> | undefined;

async function verifyLiveDatabase(): Promise<void> {
  const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database()::text AS db`;
  assertConnectedTo(testDatabaseName, rows[0]?.db ?? '');
}

/** Empties every table. Refuses to run unless the live connection is the `_test` database. */
export async function truncateAll(): Promise<void> {
  liveDatabaseVerified ??= verifyLiveDatabase();
  await liveDatabaseVerified;
  await testPrisma.$executeRaw`TRUNCATE users, products, orders, order_items, order_status_history, outbox_events, refresh_tokens RESTART IDENTITY CASCADE`;
}
