import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { assertConnectedTo, resolveTestDatabaseName } from '../db-guard/index.ts';
import { devDatabaseUrl, requireEnv } from '../test-env/index.ts';

const packageDir = fileURLToPath(new URL('../../../..', import.meta.url));
const prismaBin = fileURLToPath(new URL('../../../../node_modules/.bin/prisma', import.meta.url));

function runPrisma(args: readonly string[], databaseUrl: string): void {
  execFileSync(prismaBin, args, {
    cwd: packageDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'inherit',
  });
}

/** Connects with TEST_DATABASE_URL and checks `current_database()` before anything is applied. */
async function assertLiveDatabase(testDatabaseUrl: string, expectedName: string): Promise<void> {
  const client = new Client({ connectionString: testDatabaseUrl });
  await client.connect();
  try {
    const result = await client.query<{ db: string }>('SELECT current_database()::text AS db');
    assertConnectedTo(expectedName, result.rows[0]?.db ?? '');
  } finally {
    await client.end();
  }
}

/**
 * Prepares the test database once before a test run (Vitest global setup of any package):
 * - guards: TEST_DATABASE_URL's database name must end with `_test` and differ from DATABASE_URL's,
 *   and the live `current_database()` must equal it, before any Prisma command runs;
 * - regenerates the Prisma client (`prisma generate`);
 * - applies pending migrations to the test database (`prisma migrate deploy`, destroys nothing).
 * The test database is never reset here; per-test isolation is `truncateAll()` in `beforeEach`.
 * The Prisma CLI always gets DATABASE_URL = TEST_DATABASE_URL, so the dev database is never touched.
 */
export async function prepareTestDatabase(): Promise<void> {
  const testDatabaseUrl = requireEnv('TEST_DATABASE_URL');
  const expectedName = resolveTestDatabaseName(testDatabaseUrl, devDatabaseUrl());
  await assertLiveDatabase(testDatabaseUrl, expectedName);

  runPrisma(['generate'], testDatabaseUrl);
  runPrisma(['migrate', 'deploy'], testDatabaseUrl);
}
