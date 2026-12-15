import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { RATE_LIMIT_KEY_PREFIX } from '../../../platform/http/app/rate-limit-store/index.ts';
import { flushTestRedis } from '../flush/index.ts';
import { openTestRedis } from '../open-test-redis/index.ts';
import { keysExceptRateLimits } from './index.ts';

let redis: Redis;

beforeAll(async () => {
  redis = await openTestRedis();
});

beforeEach(async () => {
  await flushTestRedis(redis);
});

afterAll(async () => {
  await flushTestRedis(redis);
  redis.disconnect();
});

describe('keysExceptRateLimits', () => {
  it('lists every key but the rate-limit counters, a look-alike prefix included', async () => {
    await redis.set(`${RATE_LIMIT_KEY_PREFIX}global:127.0.0.1`, '1');
    await redis.set('orders:v1:products:list', '[]');
    await redis.set('orders:rate-limits', 'not a counter');

    expect((await keysExceptRateLimits(redis)).toSorted()).toEqual(['orders:rate-limits', 'orders:v1:products:list']);
  });

  it('is empty when only counters are stored', async () => {
    await redis.set(`${RATE_LIMIT_KEY_PREFIX}global:127.0.0.1`, '1');

    expect(await keysExceptRateLimits(redis)).toEqual([]);
  });
});
