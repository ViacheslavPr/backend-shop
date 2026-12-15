import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createRedisClient } from '../../../cache/redis-client/index.ts';
import { flushTestRedis } from '../../../../testing/redis/flush/index.ts';
import { openTestRedis } from '../../../../testing/redis/open-test-redis/index.ts';
import { recordingLog } from '../../../../testing/redis/redis/index.ts';
import { unreachableRedisUrl } from '../../../../testing/redis/unreachable-url/index.ts';
import { TEST_RATE_LIMIT_WINDOW_MS, TEST_WAIT_MS } from '../../../../testing/timeouts/index.ts';
import { waitUntil } from '../../../../testing/wait-until/index.ts';
import { MS_PER_MINUTE } from '../../../../shared/time/index.ts';
import type { RateLimitCounter } from '../../types.ts';
import { RATE_LIMIT_KEY_PREFIX, redisRateLimitStore } from './index.ts';

const KEY = 'global:10.0.0.1';
const STORED_KEY = `${RATE_LIMIT_KEY_PREFIX}${KEY}`;

interface Outcome {
  readonly error: Error | null;
  readonly counter: RateLimitCounter | undefined;
}

let redis: Redis;

beforeAll(async () => {
  redis = await openTestRedis();
});

beforeEach(async () => {
  await flushTestRedis(redis);
});

afterAll(() => {
  redis.disconnect();
});

function storeOn(
  client: Redis,
  onError: (error: Error) => void = () => undefined,
): InstanceType<ReturnType<typeof redisRateLimitStore>> {
  const Store = redisRateLimitStore({ redis: client, onError });
  return new Store();
}

async function increment(store: ReturnType<typeof storeOn>, windowMs: number): Promise<Outcome> {
  return new Promise((resolve) => {
    store.incr(KEY, (error, counter) => resolve({ error, counter }), windowMs, 1);
  });
}

describe('redisRateLimitStore: one fixed-window counter per key in Redis', () => {
  it('counts the first request as 1 and gives the key the window as its TTL', async () => {
    const outcome = await increment(storeOn(redis), MS_PER_MINUTE);

    expect(outcome.error).toBeNull();
    expect(outcome.counter?.current).toBe(1);
    expect(outcome.counter?.ttl).toBe(MS_PER_MINUTE);
    expect(await redis.keys('*')).toEqual([STORED_KEY]);
    expect(await redis.get(STORED_KEY)).toBe('1');
    expect(await redis.pttl(STORED_KEY)).toBeGreaterThan(MS_PER_MINUTE - TEST_WAIT_MS);
  });

  it('counts on in the same window without extending it: the TTL only goes down', async () => {
    const store = storeOn(redis);
    const first = await increment(store, MS_PER_MINUTE);

    const second = await increment(store, MS_PER_MINUTE);

    expect(second.counter?.current).toBe(2);
    expect(second.counter?.ttl).toBeLessThanOrEqual(first.counter?.ttl ?? 0);
    expect(second.counter?.ttl).toBeGreaterThan(0);
    expect(await redis.get(STORED_KEY)).toBe('2');
  });

  it('starts again at 1 once the window has passed', async () => {
    const store = storeOn(redis);
    await increment(store, TEST_RATE_LIMIT_WINDOW_MS);
    await increment(store, TEST_RATE_LIMIT_WINDOW_MS);
    await waitUntil(async () => (await redis.exists(STORED_KEY)) === 0, {
      timeoutMs: TEST_WAIT_MS,
      what: 'the counter to expire',
    });

    const next = await increment(store, TEST_RATE_LIMIT_WINDOW_MS);

    expect(next.counter?.current).toBe(1);
    expect(await redis.get(STORED_KEY)).toBe('1');
  });

  // A counter can lose its expiry outside this code (PERSIST, a restore without TTLs, a stray SET): without repair the
  // client would be refused forever with Retry-After 0.
  it('gives a counter that has no TTL the window again, and keeps counting it', async () => {
    await redis.set(STORED_KEY, '7');

    const outcome = await increment(storeOn(redis), MS_PER_MINUTE);

    expect(outcome.error).toBeNull();
    expect(outcome.counter?.current).toBe(8);
    expect(outcome.counter?.ttl).toBe(MS_PER_MINUTE);
    expect(await redis.pttl(STORED_KEY)).toBeGreaterThan(MS_PER_MINUTE - TEST_WAIT_MS);
  });

  it('has a child that is the same store: a route of its own adds no key namespace', async () => {
    const store = storeOn(redis);
    await increment(store, MS_PER_MINUTE);

    const child = store.child();
    const fromChild = await new Promise<Outcome>((resolve) => {
      child.incr(KEY, (error, counter) => resolve({ error, counter }), MS_PER_MINUTE, 1);
    });

    expect(fromChild.counter?.current).toBe(2);
    expect(await redis.keys('*')).toEqual([STORED_KEY]);
  });
});

describe('redisRateLimitStore: Redis unavailable', () => {
  it('passes the ioredis error to the callback and to onError, and throws nothing', async () => {
    const down = createRedisClient(await unreachableRedisUrl(), recordingLog());
    const failures: Error[] = [];
    try {
      const outcome = await increment(
        storeOn(down, (error) => failures.push(error)),
        MS_PER_MINUTE,
      );

      expect(outcome.counter).toBeUndefined();
      expect(outcome.error?.message).toBe("Stream isn't writeable and enableOfflineQueue options is false");
      expect(failures).toEqual([outcome.error]);
    } finally {
      down.disconnect();
    }
  });
});
