/**
 * Environment access shared by the testing helpers.
 *
 * Evaluated once per process: loads packages/database/.env (variables already set win) and remembers
 * DATABASE_URL as it was *before* truncate.ts points it at the test database. prepare.ts compares the
 * test database against this original value; reading process.env later would see the override and
 * wrongly report "same database".
 */

process.loadEnvFile(new URL('../../.env', import.meta.url));

const devDatabaseUrlBeforeOverride: string | undefined = process.env['DATABASE_URL'];

/** DATABASE_URL (dev database) as loaded, before the testing helpers redirected it to the test database. */
export function devDatabaseUrl(): string | undefined {
  return devDatabaseUrlBeforeOverride;
}

/** Returns a non-empty environment variable or throws naming where it is expected. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set (expected in packages/database/.env)`);
  }
  return value;
}
