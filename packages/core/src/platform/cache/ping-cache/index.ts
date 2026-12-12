import type { Redis } from 'ioredis';
import { succeedsWithin } from '../../../shared/succeeds-within/index.ts';

/** A client with the offline queue on and no command timeout (ioredis defaults) would hold a PING forever. */
export const CACHE_PING_TIMEOUT_MS = 750;

/** Whether Redis answers PING within CACHE_PING_TIMEOUT_MS, whatever the client's own options; never throws. */
export async function pingCache(redis: Redis): Promise<boolean> {
  return succeedsWithin(() => redis.ping(), CACHE_PING_TIMEOUT_MS);
}
