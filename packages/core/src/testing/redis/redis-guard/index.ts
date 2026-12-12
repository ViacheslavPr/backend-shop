import type { Redis } from 'ioredis';

/**
 * Guards that stop the test suite from touching any Redis database but the dedicated index 15.
 * resolveTestRedisDb checks the URLs; assertConnectedToDb checks the live connection via CLIENT INFO.
 */

export class UnsafeTestRedisError extends Error {
  override name = 'UnsafeTestRedisError';
}

export const TEST_REDIS_DB = 15;

/** A Redis URL without a path selects database 0. */
const DEFAULT_REDIS_DB = 0;
const DB_INDEX_PATTERN = /^\d+$/;
const CLIENT_INFO_DB_PATTERN = /(?:^|\s)db=(\d+)(?:\s|$)/;

function databaseIndex(variable: string, url: string): number {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error: unknown) {
    throw new UnsafeTestRedisError(`${variable} is not a valid URL`, { cause: error });
  }
  const segment = parsed.pathname.replace(/^\//, '');
  if (segment === '') {
    return DEFAULT_REDIS_DB;
  }
  if (!DB_INDEX_PATTERN.test(segment)) {
    throw new UnsafeTestRedisError(`${variable} has an invalid Redis database index "${segment}"`);
  }
  return Number(segment);
}

/** Returns the database index of TEST_REDIS_URL after checking it is 15 and differs from REDIS_URL's index. */
export function resolveTestRedisDb(testRedisUrl: string, devRedisUrl: string | undefined): number {
  const testDb = databaseIndex('TEST_REDIS_URL', testRedisUrl);
  if (testDb !== TEST_REDIS_DB) {
    throw new UnsafeTestRedisError(`TEST_REDIS_URL points at Redis database ${testDb}, expected ${TEST_REDIS_DB}`);
  }
  if (devRedisUrl === undefined || devRedisUrl === '') {
    return testDb;
  }
  assertDiffersFromDev(testDb, databaseIndex('REDIS_URL', devRedisUrl));
  return testDb;
}

function assertDiffersFromDev(testDb: number, devDb: number): void {
  if (devDb === testDb) {
    throw new UnsafeTestRedisError(`TEST_REDIS_URL and REDIS_URL point at the same Redis database ${testDb}`);
  }
}

/** Throws unless the live connection really is on the expected database index. */
export async function assertConnectedToDb(redis: Redis, expectedDb: number): Promise<void> {
  const actualDb = connectionDb(await redis.client('INFO'));
  if (actualDb !== expectedDb) {
    throw new UnsafeTestRedisError(`Test connection is on Redis database ${actualDb}, expected ${expectedDb}`);
  }
}

function connectionDb(clientInfo: string): number {
  const match = CLIENT_INFO_DB_PATTERN.exec(clientInfo);
  if (match?.[1] === undefined) {
    throw new UnsafeTestRedisError(`CLIENT INFO reported no database index: ${clientInfo}`);
  }
  return Number(match[1]);
}
