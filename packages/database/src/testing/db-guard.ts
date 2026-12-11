/**
 * Guards that stop the test suite from touching anything but a dedicated test database.
 * Pure functions (unit-tested in test/db-guard.test.ts). The live `current_database()` check
 * runs in prepare.ts (before migrations) and truncate.ts (before the first TRUNCATE).
 */

export class UnsafeTestDatabaseError extends Error {
  override name = 'UnsafeTestDatabaseError';
}

const TEST_DB_SUFFIX = '_test';

function databaseName(variable: string, url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error: unknown) {
    throw new UnsafeTestDatabaseError(`${variable} is not a valid URL`, { cause: error });
  }
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (name === '') {
    throw new UnsafeTestDatabaseError(`${variable} has no database name`);
  }
  return name;
}

/**
 * Returns the database name from TEST_DATABASE_URL after checking that it ends with `_test`
 * and differs from the database name in DATABASE_URL (host/port spelling is ignored on purpose).
 */
export function resolveTestDatabaseName(testDatabaseUrl: string, devDatabaseUrl: string | undefined): string {
  const testName = databaseName('TEST_DATABASE_URL', testDatabaseUrl);
  if (!testName.endsWith(TEST_DB_SUFFIX)) {
    throw new UnsafeTestDatabaseError(
      `TEST_DATABASE_URL points at database "${testName}", whose name does not end with "${TEST_DB_SUFFIX}"`,
    );
  }
  if (devDatabaseUrl === undefined || devDatabaseUrl === '') {
    return testName;
  }
  assertDiffersFromDev(testName, databaseName('DATABASE_URL', devDatabaseUrl));
  return testName;
}

function assertDiffersFromDev(testName: string, devName: string): void {
  if (devName === testName) {
    throw new UnsafeTestDatabaseError(`TEST_DATABASE_URL and DATABASE_URL point at the same database name "${testName}"`);
  }
}

/** Throws unless the live connection really is the expected test database. */
export function assertConnectedTo(expectedName: string, actualName: string): void {
  if (actualName !== expectedName) {
    throw new UnsafeTestDatabaseError(
      `Test connection is on database "${actualName}", expected "${expectedName}"`,
    );
  }
}
