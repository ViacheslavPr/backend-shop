/** Loads packages/core/.env once per process (variables already set win). */
process.loadEnvFile(new URL('../../../../.env', import.meta.url));

/** Returns a non-empty environment variable or throws naming where it is expected. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set (expected in packages/core/.env)`);
  }
  return value;
}

/** Redis URL of the test database. Tests never use REDIS_URL. */
export const testRedisUrl: string = requireEnv('TEST_REDIS_URL');

/** REDIS_URL (dev database), only to prove the test database differs from it. */
export const devRedisUrl: string | undefined = process.env['REDIS_URL'];
