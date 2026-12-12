import type { Redis } from 'ioredis';
import { TEST_POLL_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';

/** createRedisClient disables the offline queue, so commands fail until the client is 'ready': tests wait here first. */
export async function waitForRedisReady(redis: Redis, timeoutMs: number = TEST_WAIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (redis.status !== 'ready') {
    if (Date.now() > deadline) throw new Error(`redis client not ready, status: ${redis.status}`);
    await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
  }
}
