import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { createPrismaClient } from '../../../platform/db/create-prisma-client/index.ts';
import { assertConnectedTo, resolveTestDatabaseName } from '../db-guard/index.ts';
import { devDatabaseUrl, requireEnv } from '../test-env/index.ts';

/** Connection string of the test database. Tests never use DATABASE_URL (dev DB). */
export const testDatabaseUrl: string = requireEnv('TEST_DATABASE_URL');

// Checked before DATABASE_URL is overridden below: name must end with `_test` and differ from the dev DB.
const testDatabaseName = resolveTestDatabaseName(testDatabaseUrl, devDatabaseUrl());

// Any client created with the default connection string inside tests also points at the test DB.
process.env['DATABASE_URL'] = testDatabaseUrl;

export const testPrisma: PrismaClient = createPrismaClient(testDatabaseUrl);

let liveDatabaseVerified: Promise<void> | undefined;

async function verifyLiveDatabase(): Promise<void> {
  const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database()::text AS db`;
  assertConnectedTo(testDatabaseName, rows[0]?.db ?? '');
}

/** Empties all 7 tables. Refuses to run unless the live connection is the `_test` database. */
export async function truncateAll(): Promise<void> {
  liveDatabaseVerified ??= verifyLiveDatabase();
  await liveDatabaseVerified;
  await testPrisma.$executeRaw`TRUNCATE users, products, orders, order_items, order_status_history, outbox_events, refresh_tokens RESTART IDENTITY CASCADE`;
}
