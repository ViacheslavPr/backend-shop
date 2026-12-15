import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { buildTestApp } from '../../../../../testing/http/test-app/index.ts';
import { openTestRedis } from '../../../../../testing/redis/open-test-redis/index.ts';
import { MS_PER_MINUTE } from '../../../../../shared/time/index.ts';
import { RATE_LIMIT_WINDOW_MS } from '../index.ts';
import type { RateLimit, RateLimitOptions } from '../../../types.ts';

const VALID: RateLimit = { max: 1, windowMs: 1 };

let redis: Redis;

beforeAll(async () => {
  redis = await openTestRedis();
});

afterAll(() => {
  redis.disconnect();
});

function build(options: Omit<RateLimitOptions, 'redis'>): () => unknown {
  return () => buildTestApp(undefined, { rateLimit: { redis, ...options } });
}

describe('RATE_LIMIT_WINDOW_MS', () => {
  it('is one minute, the window of every limit the apps configure', () => {
    expect(RATE_LIMIT_WINDOW_MS).toBe(MS_PER_MINUTE);
  });
});

describe('registerRateLimit options', () => {
  it('accepts the smallest limit: 1 request per 1 ms', async () => {
    const testApp = buildTestApp(undefined, {
      rateLimit: { redis, global: VALID, buckets: [{ name: 'auth', limit: VALID, routes: ['POST /login'] }] },
    });
    testApp.app.post('/login', async () => ({}));

    await expect(testApp.app.ready()).resolves.toBe(testApp.app);
    await testApp.close();
  });

  it.each([
    ['max', 0, 'max must be a positive integer, got 0'],
    ['max', -1, 'max must be a positive integer, got -1'],
    ['max', 1.5, 'max must be a positive integer, got 1.5'],
    ['max', Number.NaN, 'max must be a positive integer, got NaN'],
    ['windowMs', 0, 'windowMs must be a positive integer, got 0'],
    ['windowMs', 0.5, 'windowMs must be a positive integer, got 0.5'],
  ] as const)('refuses a global %s of %d', (field, value, reason) => {
    expect(build({ global: { ...VALID, [field]: value } })).toThrow(new Error(`Rate limit "global": ${reason}`));
  });

  it('refuses an invalid limit of a bucket, naming the bucket', () => {
    expect(
      build({
        global: VALID,
        buckets: [{ name: 'auth', limit: { max: 0, windowMs: MS_PER_MINUTE }, routes: ['POST /login'] }],
      }),
    ).toThrow(new Error('Rate limit "auth": max must be a positive integer, got 0'));
  });

  it('refuses a bucket named like the global one, whose counters it would share', () => {
    expect(build({ global: VALID, buckets: [{ name: 'global', limit: VALID, routes: ['POST /login'] }] })).toThrow(
      new Error('Rate limit bucket "global" is named twice'),
    );
  });

  it('refuses, when the app gets ready, a bucket route the app never registered: it would fall back to the global limit', async () => {
    const testApp = buildTestApp(undefined, {
      rateLimit: { redis, global: VALID, buckets: [{ name: 'auth', limit: VALID, routes: ['POST /auth/logn'] }] },
    });
    testApp.app.post('/auth/login', async () => ({}));

    await expect(testApp.app.ready()).rejects.toThrow(
      new Error('Rate limit bucket "auth" names POST /auth/logn, which is no route of the app'),
    );
    await testApp.close();
  });

  it('refuses a route in two buckets', () => {
    const buckets = [
      { name: 'a', limit: VALID, routes: ['POST /login'] },
      { name: 'b', limit: VALID, routes: ['POST /login'] },
    ];

    expect(build({ global: VALID, buckets })).toThrow(new Error('Route POST /login is in two rate limit buckets'));
  });
});
