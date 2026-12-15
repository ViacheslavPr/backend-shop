import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import type { Redis } from 'ioredis';
import { PROBLEM_JSON } from '../../../../testing/http/problem/index.ts';
import { LEVEL_INFO } from '../../../../testing/http/log-levels/index.ts';
import {
  BESIDE_EXEMPT_URL,
  CREDENTIALS_BUCKET,
  EXEMPT_PATH,
  INJECT_CLIENT_IP,
  GUARDED_URL,
  LIMITED_URL,
  LOGIN_URL,
  OK_BODY,
  OTHER_LIMITED_URL,
  REGISTER_URL,
  SEARCH_BUCKET,
  SEARCH_URL,
  UNDER_EXEMPT_URL,
  buildRateLimitTestApp,
} from '../../../../testing/http/rate-limit-app/index.ts';
import { flushTestRedis } from '../../../../testing/redis/flush/index.ts';
import { openTestRedis } from '../../../../testing/redis/open-test-redis/index.ts';
import { TEST_RATE_LIMIT_WINDOW_MS, TEST_WAIT_MS } from '../../../../testing/timeouts/index.ts';
import { waitUntil } from '../../../../testing/wait-until/index.ts';
import { MS_PER_MINUTE, MS_PER_SECOND } from '../../../../shared/time/index.ts';
import { HEALTH_PATH } from '../health/index.ts';
import { READY_PATH } from '../readiness/index.ts';
import { RATE_LIMIT_KEY_PREFIX } from '../rate-limit-store/index.ts';
import { RATE_LIMITED_DETAIL } from '../../errors/rate-limited-error/index.ts';
import { GLOBAL_BUCKET } from './index.ts';
import type { RateLimit } from '../../types.ts';
import type { TestApp } from '../../../../testing/types.ts';

const GLOBAL: RateLimit = { max: 3, windowMs: MS_PER_MINUTE };
const CREDENTIALS: RateLimit = { max: 2, windowMs: MS_PER_MINUTE };
const WINDOW_SECONDS = String(MS_PER_MINUTE / MS_PER_SECOND);
// inject's default client address.
const CLIENT_IP = INJECT_CLIENT_IP;
const GLOBAL_KEY = `${RATE_LIMIT_KEY_PREFIX}${GLOBAL_BUCKET}:${CLIENT_IP}`;
const CREDENTIALS_KEY = `${RATE_LIMIT_KEY_PREFIX}${CREDENTIALS_BUCKET}:${CLIENT_IP}`;
const LIMIT_HEADER_NAMES = ['retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'] as const;

let redis: Redis;
let testApp: TestApp;

beforeAll(async () => {
  redis = await openTestRedis();
});

beforeEach(async () => {
  await flushTestRedis(redis);
  testApp = buildRateLimitTestApp({ redis, global: GLOBAL, credentials: CREDENTIALS });
  await testApp.app.ready();
});

afterEach(async () => {
  await testApp.close();
});

afterAll(async () => {
  await flushTestRedis(redis);
  redis.disconnect();
});

function limitHeadersOf(response: LightMyRequestResponse): Record<string, unknown> {
  return Object.fromEntries(
    LIMIT_HEADER_NAMES.filter((name) => name in response.headers).map((name) => [name, response.headers[name]]),
  );
}

function counting(limit: number, remaining: number): Record<string, string> {
  return {
    'x-ratelimit-limit': String(limit),
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-reset': WINDOW_SECONDS,
  };
}

function exceeded(limit: number): Record<string, string> {
  return { ...counting(limit, 0), 'retry-after': WINDOW_SECONDS };
}

async function send(app: TestApp['app'], method: 'GET' | 'POST', url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method, url });
}

async function sendTimes(
  times: number,
  request: { readonly method: 'GET' | 'POST' | 'HEAD'; readonly url: string },
  app: TestApp['app'] = testApp.app,
): Promise<LightMyRequestResponse[]> {
  const responses: LightMyRequestResponse[] = [];
  for (let sent = 0; sent < times; sent += 1) responses.push(await app.inject(request));
  return responses;
}

function summary(response: LightMyRequestResponse): { status: number; headers: Record<string, unknown> } {
  return { status: response.statusCode, headers: limitHeadersOf(response) };
}

describe('registerRateLimit: the global bucket', () => {
  it('lets N requests through, counting x-ratelimit-remaining down to 0', async () => {
    const responses = await sendTimes(GLOBAL.max, { method: 'GET', url: LIMITED_URL });

    expect(responses.map((response) => ({ ...summary(response), body: response.json() }))).toEqual([
      { status: 200, headers: counting(GLOBAL.max, 2), body: OK_BODY },
      { status: 200, headers: counting(GLOBAL.max, 1), body: OK_BODY },
      { status: 200, headers: counting(GLOBAL.max, 0), body: OK_BODY },
    ]);
  });

  it('answers request N+1 with 429 RATE_LIMITED problem+json, Retry-After and x-ratelimit-*', async () => {
    await sendTimes(GLOBAL.max, { method: 'GET', url: LIMITED_URL });

    const response = await testApp.app.inject({
      method: 'GET',
      url: `${LIMITED_URL}?page=2`,
      headers: { 'x-request-id': 'over-the-limit' },
    });

    expect(response.statusCode).toBe(429);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.headers['x-request-id']).toBe('over-the-limit');
    expect(limitHeadersOf(response)).toEqual(exceeded(GLOBAL.max));
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      code: 'RATE_LIMITED',
      detail: RATE_LIMITED_DETAIL,
      instance: LIMITED_URL,
      requestId: 'over-the-limit',
    });
  });

  it('logs the 429 at info with its code and status, as every other client error', async () => {
    await sendTimes(GLOBAL.max + 1, { method: 'GET', url: LIMITED_URL });

    const logged = testApp.logLines().filter((line) => line['code'] === 'RATE_LIMITED');

    expect(logged.map((line) => ({ level: line['level'], msg: line['msg'], status: line['status'] }))).toEqual([
      { level: LEVEL_INFO, msg: RATE_LIMITED_DETAIL, status: 429 },
    ]);
  });

  it('keeps one counter per client in Redis with the window as its TTL, and nothing else', async () => {
    await sendTimes(2, { method: 'GET', url: LIMITED_URL });

    expect(await redis.keys('*')).toEqual([GLOBAL_KEY]);
    expect(await redis.get(GLOBAL_KEY)).toBe('2');
    expect(await redis.pttl(GLOBAL_KEY)).toBeGreaterThan(MS_PER_MINUTE - TEST_WAIT_MS);
    expect(await redis.pttl(GLOBAL_KEY)).toBeLessThanOrEqual(MS_PER_MINUTE);
  });

  it('shares one counter between every route no bucket names', async () => {
    await sendTimes(2, { method: 'GET', url: LIMITED_URL });
    const third = await send(testApp.app, 'GET', OTHER_LIMITED_URL);

    const fourth = await send(testApp.app, 'GET', LIMITED_URL);

    expect([summary(third), summary(fourth)]).toEqual([
      { status: 200, headers: counting(GLOBAL.max, 0) },
      { status: 429, headers: exceeded(GLOBAL.max) },
    ]);
  });

  it('counts requests an auth hook refuses: the limit runs first, so request N+1 is 429, not 401', async () => {
    const refused = await sendTimes(GLOBAL.max, { method: 'GET', url: GUARDED_URL });

    const over = await send(testApp.app, 'GET', GUARDED_URL);

    expect(refused.map(summary)).toEqual([
      { status: 401, headers: counting(GLOBAL.max, 2) },
      { status: 401, headers: counting(GLOBAL.max, 1) },
      { status: 401, headers: counting(GLOBAL.max, 0) },
    ]);
    expect(summary(over)).toEqual({ status: 429, headers: exceeded(GLOBAL.max) });
    expect(over.json()).toMatchObject({ code: 'RATE_LIMITED' });
  });
});

describe('registerRateLimit: a named bucket', () => {
  it('counts HEAD of a GET route in the bucket of the GET, so HEAD cannot dodge it', async () => {
    const answers = [
      await testApp.app.inject({ method: 'GET', url: SEARCH_URL }),
      await testApp.app.inject({ method: 'HEAD', url: SEARCH_URL }),
      await testApp.app.inject({ method: 'HEAD', url: SEARCH_URL }),
    ];

    expect(answers.map(summary)).toEqual([
      { status: 200, headers: counting(CREDENTIALS.max, 1) },
      { status: 200, headers: counting(CREDENTIALS.max, 0) },
      { status: 429, headers: exceeded(CREDENTIALS.max) },
    ]);
    expect(await redis.keys('*')).toEqual([`${RATE_LIMIT_KEY_PREFIX}${SEARCH_BUCKET}:${CLIENT_IP}`]);
  });

  it('counts every route of the bucket in one counter of its own, stricter than the global one', async () => {
    const login = await send(testApp.app, 'POST', LOGIN_URL);
    const register = await send(testApp.app, 'POST', REGISTER_URL);

    const over = await send(testApp.app, 'POST', LOGIN_URL);

    expect([login, register, over].map(summary)).toEqual([
      { status: 200, headers: counting(CREDENTIALS.max, 1) },
      { status: 200, headers: counting(CREDENTIALS.max, 0) },
      { status: 429, headers: exceeded(CREDENTIALS.max) },
    ]);
    expect(over.json()).toMatchObject({ status: 429, code: 'RATE_LIMITED', instance: LOGIN_URL });
    expect(await redis.keys('*')).toEqual([CREDENTIALS_KEY]);
    expect(await redis.get(CREDENTIALS_KEY)).toBe('3');
  });

  it('leaves the global bucket untouched while the named one is exhausted', async () => {
    await sendTimes(CREDENTIALS.max + 1, { method: 'POST', url: LOGIN_URL });

    const elsewhere = await send(testApp.app, 'GET', LIMITED_URL);

    expect(summary(elsewhere)).toEqual({ status: 200, headers: counting(GLOBAL.max, 2) });
    expect((await redis.keys('*')).toSorted()).toEqual([CREDENTIALS_KEY, GLOBAL_KEY]);
    expect(await redis.get(GLOBAL_KEY)).toBe('1');
  });

  it('leaves the named bucket open while the global one is exhausted', async () => {
    await sendTimes(GLOBAL.max + 1, { method: 'GET', url: LIMITED_URL });

    const login = await send(testApp.app, 'POST', LOGIN_URL);

    expect(summary(login)).toEqual({ status: 200, headers: counting(CREDENTIALS.max, 1) });
  });
});

describe('registerRateLimit: URL variants of a bucket route (keyed on the matched route, not the raw URL)', () => {
  it.each([
    ['a query string', `${LOGIN_URL}?attempt=2`],
    ['a percent-encoded path', LOGIN_URL.replace('login', 'l%6Fgin')],
  ])('counts %s in the bucket of the route it reaches', async (_variant, url) => {
    await send(testApp.app, 'POST', LOGIN_URL);
    await send(testApp.app, 'POST', LOGIN_URL);

    const variant = await send(testApp.app, 'POST', url);

    expect(summary(variant)).toEqual({ status: 429, headers: exceeded(CREDENTIALS.max) });
    expect(await redis.keys('*')).toEqual([CREDENTIALS_KEY]);
    expect(await redis.get(CREDENTIALS_KEY)).toBe('3');
  });

  it.each([
    ['a trailing slash', `${LOGIN_URL}/`],
    ['another case', LOGIN_URL.toUpperCase()],
    ['a doubled slash', LOGIN_URL.replace('/login', '//login')],
    ['a path parameter', `${LOGIN_URL};x`],
  ])('cannot reach the route with %s: 404, so there is no handler to bypass the bucket into', async (_variant, url) => {
    await sendTimes(CREDENTIALS.max + 1, { method: 'POST', url: LOGIN_URL });

    const variant = await send(testApp.app, 'POST', url);

    expect(summary(variant)).toEqual({ status: 404, headers: {} });
    expect(await redis.get(CREDENTIALS_KEY)).toBe(String(CREDENTIALS.max + 1));
  });
});

describe('registerRateLimit: routes never limited', () => {
  it.each([HEALTH_PATH, READY_PATH, EXEMPT_PATH, UNDER_EXEMPT_URL])(
    'serves GET %s past the global limit, without x-ratelimit-* and without a counter',
    async (url) => {
      await sendTimes(GLOBAL.max + 1, { method: 'GET', url: LIMITED_URL });

      const responses = await sendTimes(GLOBAL.max + 1, { method: 'GET', url });

      expect(responses.map(summary)).toEqual(responses.map(() => ({ status: 200, headers: {} })));
      expect(await redis.keys('*')).toEqual([GLOBAL_KEY]);
      expect(await redis.get(GLOBAL_KEY)).toBe(String(GLOBAL.max + 1));
    },
  );

  it('limits a path that only starts like an exempt one', async () => {
    await sendTimes(GLOBAL.max, { method: 'GET', url: LIMITED_URL });

    const beside = await send(testApp.app, 'GET', BESIDE_EXEMPT_URL);

    expect(summary(beside)).toEqual({ status: 429, headers: exceeded(GLOBAL.max) });
  });

  it('leaves a request no route matches alone: 404 without x-ratelimit-* and without a counter', async () => {
    const responses = await sendTimes(GLOBAL.max + 1, { method: 'GET', url: '/no/such/route' });

    expect(responses.map(summary)).toEqual(responses.map(() => ({ status: 404, headers: {} })));
    expect(await redis.keys('*')).toEqual([]);
  });
});

describe('registerRateLimit: the window', () => {
  it('serves the client again once the window has passed, with a fresh count', async () => {
    const shortApp = buildRateLimitTestApp({
      redis,
      global: { max: 1, windowMs: TEST_RATE_LIMIT_WINDOW_MS },
      credentials: CREDENTIALS,
    });
    try {
      await shortApp.app.ready();
      const [first, over] = await sendTimes(2, { method: 'GET', url: LIMITED_URL }, shortApp.app);
      await waitUntil(async () => (await redis.exists(GLOBAL_KEY)) === 0, {
        timeoutMs: TEST_WAIT_MS,
        what: 'the window to pass',
      });

      const after = await send(shortApp.app, 'GET', LIMITED_URL);

      expect([first?.statusCode, over?.statusCode, after.statusCode]).toEqual([200, 429, 200]);
      expect(after.headers['x-ratelimit-remaining']).toBe('0');
      expect(await redis.get(GLOBAL_KEY)).toBe('1');
    } finally {
      await shortApp.close();
    }
  });
});

describe('registerRateLimit: several instances of the app', () => {
  it('admits exactly max of a concurrent burst split across two instances: the count is atomic in Redis', async () => {
    const otherRedis = await openTestRedis();
    const other = buildRateLimitTestApp({ redis: otherRedis, global: GLOBAL, credentials: CREDENTIALS });
    const burst = 10;
    try {
      await other.app.ready();

      const answers = await Promise.all(
        Array.from({ length: burst }, (_, index) =>
          (index % 2 === 0 ? testApp.app : other.app).inject({ method: 'GET', url: LIMITED_URL }),
        ),
      );

      const statuses = answers.map((response) => response.statusCode);
      expect(statuses.filter((status) => status === 200)).toHaveLength(GLOBAL.max);
      expect(statuses.filter((status) => status === 429)).toHaveLength(burst - GLOBAL.max);
      expect(await redis.get(GLOBAL_KEY)).toBe(String(burst));
      expect(await redis.pttl(GLOBAL_KEY)).toBeGreaterThan(0);
    } finally {
      await other.close();
      otherRedis.disconnect();
    }
  });

  it('holds the limit across two instances on one Redis, each with its own client', async () => {
    const otherRedis = await openTestRedis();
    const other = buildRateLimitTestApp({ redis: otherRedis, global: GLOBAL, credentials: CREDENTIALS });
    try {
      await other.app.ready();

      const answers = [
        await send(testApp.app, 'GET', LIMITED_URL),
        await send(other.app, 'GET', LIMITED_URL),
        await send(testApp.app, 'GET', LIMITED_URL),
        await send(other.app, 'GET', LIMITED_URL),
        await send(testApp.app, 'GET', LIMITED_URL),
      ];

      expect(answers.map(summary)).toEqual([
        { status: 200, headers: counting(GLOBAL.max, 2) },
        { status: 200, headers: counting(GLOBAL.max, 1) },
        { status: 200, headers: counting(GLOBAL.max, 0) },
        { status: 429, headers: exceeded(GLOBAL.max) },
        { status: 429, headers: exceeded(GLOBAL.max) },
      ]);
      expect(await redis.get(GLOBAL_KEY)).toBe('5');
    } finally {
      await other.close();
      otherRedis.disconnect();
    }
  });
});
