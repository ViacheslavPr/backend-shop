import type { Redis } from 'ioredis';
import { TEST_WAIT_MS } from '../../timeouts/index.ts';
import { waitUntil } from '../../wait-until/index.ts';

/** createRedisClient disables the offline queue, so commands fail until the client is 'ready': tests wait here first. */
export async function waitForRedisReady(redis: Redis, timeoutMs: number = TEST_WAIT_MS): Promise<void> {
  await waitUntil(() => redis.status === 'ready', {
    timeoutMs,
    what: 'the redis client to be ready',
    timeoutError: () => new Error(`redis client not ready, status: ${redis.status}`),
  });
}
