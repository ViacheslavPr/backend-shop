import { Redis } from 'ioredis';
import { assertConnectedToDb, resolveTestRedisDb } from '../redis-guard/index.ts';
import { devRedisUrl, testRedisUrl } from '../test-env/index.ts';

const PREPARE_CONNECT_TIMEOUT_MS = 2000;

/** Vitest global setup: URL guard, PING, then the live check that the connection is on the test database. */
export async function prepareTestRedis(): Promise<void> {
  const expectedDb = resolveTestRedisDb(testRedisUrl, devRedisUrl);
  const redis = await connectOnce(testRedisUrl);
  try {
    await redis.ping();
    await assertConnectedToDb(redis, expectedDb);
  } finally {
    redis.disconnect();
  }
}

/** A single connection attempt without reconnects, so a stopped Redis fails the run at once. */
async function connectOnce(url: string): Promise<Redis> {
  const redis = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    connectTimeout: PREPARE_CONNECT_TIMEOUT_MS,
    retryStrategy: () => null,
  });
  // The failure is reported by the rejected connect() below; the listener only stops ioredis printing it too.
  redis.on('error', () => undefined);
  try {
    await redis.connect();
  } catch (error: unknown) {
    redis.disconnect();
    throw new Error(
      `Test Redis at ${new URL(url).host} (TEST_REDIS_URL) is unreachable; start it with docker compose up -d`,
      {
        cause: error,
      },
    );
  }
  return redis;
}
