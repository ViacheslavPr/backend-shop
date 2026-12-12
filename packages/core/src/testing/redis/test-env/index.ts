// db/test-env loads packages/core/.env once per process (variables already set win).
import { requireEnv } from '../../db/test-env/index.ts';

/** Redis URL of the test database. Tests never use REDIS_URL. */
export const testRedisUrl: string = requireEnv('TEST_REDIS_URL');

/** REDIS_URL (dev database), only to prove the test database differs from it. */
export const devRedisUrl: string | undefined = process.env['REDIS_URL'];
