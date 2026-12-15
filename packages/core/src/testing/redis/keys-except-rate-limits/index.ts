import type { Redis } from 'ioredis';
import { RATE_LIMIT_KEY_PREFIX } from '../../../platform/http/app/rate-limit-store/index.ts';

/**
 * Every key in the database but the rate limiter's counters, in the order Redis lists them: what a test of the
 * catalog cache inspects, now that every request through an app also leaves a counter beside it.
 */
export async function keysExceptRateLimits(redis: Redis): Promise<string[]> {
  return (await redis.keys('*')).filter((key) => !key.startsWith(RATE_LIMIT_KEY_PREFIX));
}
