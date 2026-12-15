import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { RATE_LIMIT_WINDOW_MS } from '@orders/core/http';
import {
  GLOBAL_BUCKET,
  INJECT_CLIENT_IP,
  LEVEL_WARN,
  PROBLEM_JSON,
  RATE_LIMITED_DETAIL,
  RATE_LIMIT_KEY_PREFIX,
  RATE_LIMIT_UNAVAILABLE_MESSAGE,
  TEST_PROXY_IP,
  openTestRedis,
  truncateAll,
  unreachableRedisUrl,
} from '@orders/core/testing';
import { MS_PER_SECOND } from '@orders/core';
import type { RedisClient } from '@orders/core';
import { LOGIN_BUCKET, TOKEN_BUCKET } from '../../app.ts';
import { buildTestApp } from '../../testing/build-test-app/index.ts';
import type { PublicRateLimits } from '../../types.ts';
import type { PublicApiTestApp, PublicApiTestAppOverrides } from '../../testing/types.ts';

// Small limits, so each bucket is exhausted in a few requests; production reads 100, 10 and 30 from the config.
const LIMITS: PublicRateLimits = {
  global: { max: 3, windowMs: RATE_LIMIT_WINDOW_MS },
  credentials: { max: 2, windowMs: RATE_LIMIT_WINDOW_MS },
  session: { max: 3, windowMs: RATE_LIMIT_WINDOW_MS },
};
const WINDOW_SECONDS = String(RATE_LIMIT_WINDOW_MS / MS_PER_SECOND);
const GLOBAL_MAX = LIMITS.global.max;
const CREDENTIALS_MAX = LIMITS.credentials.max;
const SESSION_MAX = LIMITS.session.max;
const CLIENT_IP = INJECT_CLIENT_IP;
const LIMIT_HEADERS = ['retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'] as const;
const PROXY_IP = TEST_PROXY_IP;

type Method = 'GET' | 'POST';

const apps: PublicApiTestApp[] = [];
const inspector: Promise<RedisClient> = openTestRedis();

// The fail-fast client drops commands until it is connected: a request before that would be served uncounted.
async function readyApp(overrides: PublicApiTestAppOverrides = {}): Promise<PublicApiTestApp> {
  const testApp = buildTestApp({ rateLimits: LIMITS, ...overrides });
  apps.push(testApp);
  await testApp.app.ready();
  await testApp.redisReady();
  return testApp;
}

async function downApp(): Promise<PublicApiTestApp> {
  const testApp = buildTestApp({ rateLimits: LIMITS, redisUrl: await unreachableRedisUrl() });
  apps.push(testApp);
  await testApp.app.ready();
  return testApp;
}

/** The rate-limit counters in Redis, without the catalog cache entries the same requests write. */
async function counterKeys(): Promise<string[]> {
  return (await (await inspector).keys(`${RATE_LIMIT_KEY_PREFIX}*`)).toSorted();
}

beforeEach(async () => {
  await truncateAll();
  await (await inspector).flushdb();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((testApp) => testApp.close()));
});

afterAll(async () => {
  const redis = await inspector;
  await redis.flushdb();
  redis.disconnect();
});

function keyOf(bucket: string, ip: string = CLIENT_IP): string {
  return `${RATE_LIMIT_KEY_PREFIX}${bucket}:${ip}`;
}

interface Sent {
  readonly method: Method;
  readonly url: string;
  readonly headers?: Record<string, string>;
}

async function send(testApp: PublicApiTestApp, { method, url, headers = {} }: Sent): Promise<LightMyRequestResponse> {
  // An empty JSON body: the auth routes answer 400 without touching the database, which is all a count needs.
  const payload = method === 'POST' ? {} : undefined;
  return testApp.app.inject({ method, url, headers, payload });
}

async function sendTimes(testApp: PublicApiTestApp, times: number, request: Sent): Promise<LightMyRequestResponse[]> {
  const responses: LightMyRequestResponse[] = [];
  for (let sent = 0; sent < times; sent += 1) responses.push(await send(testApp, request));
  return responses;
}

function summary(response: LightMyRequestResponse): { status: number; headers: Record<string, unknown> } {
  const headers = Object.fromEntries(
    LIMIT_HEADERS.filter((name) => name in response.headers).map((name) => [name, response.headers[name]]),
  );
  return { status: response.statusCode, headers };
}

function counting(max: number, remaining: number): Record<string, string> {
  return {
    'x-ratelimit-limit': String(max),
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-reset': WINDOW_SECONDS,
  };
}

function exceeded(max: number): Record<string, string> {
  return { ...counting(max, 0), 'retry-after': WINDOW_SECONDS };
}

describe('public API: the global limit', () => {
  it('serves GET /products N times, then answers 429 RATE_LIMITED in the problem+json shape of every error', async () => {
    const testApp = await readyApp();

    const served = await sendTimes(testApp, GLOBAL_MAX, { method: 'GET', url: '/products' });
    const over = await send(testApp, { method: 'GET', url: '/products', headers: { 'x-request-id': 'too-many' } });

    expect(served.map(summary)).toEqual([
      { status: 200, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 1) },
      { status: 200, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 2) },
      { status: 200, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 3) },
    ]);
    expect(summary(over)).toEqual({ status: 429, headers: exceeded(GLOBAL_MAX) });
    expect(over.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(over.json()).toEqual({
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      code: 'RATE_LIMITED',
      detail: RATE_LIMITED_DETAIL,
      instance: '/products',
      requestId: 'too-many',
    });
    expect(await counterKeys()).toEqual([keyOf(GLOBAL_BUCKET)]);
    expect(await (await inspector).get(keyOf(GLOBAL_BUCKET))).toBe('4');
  });

  it('counts GET /orders without a token: the limit runs before the token check, so request N+1 is 429, not 401', async () => {
    const testApp = await readyApp();

    const refused = await sendTimes(testApp, GLOBAL_MAX, { method: 'GET', url: '/orders' });
    const over = await send(testApp, { method: 'GET', url: '/orders' });

    expect(refused.map(summary)).toEqual([
      { status: 401, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 1) },
      { status: 401, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 2) },
      { status: 401, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 3) },
    ]);
    expect(summary(over)).toEqual({ status: 429, headers: exceeded(GLOBAL_MAX) });
    expect(over.headers['www-authenticate']).toBeUndefined();
  });

  it.each(['/health', '/ready', '/openapi.json', '/docs', '/docs/json'])(
    'never limits GET %s, and keeps no counter for it',
    async (url) => {
      const testApp = await readyApp();
      await sendTimes(testApp, GLOBAL_MAX + 1, { method: 'GET', url: '/products' });

      const responses = await sendTimes(testApp, GLOBAL_MAX + 1, { method: 'GET', url });

      expect(responses.map(summary)).toEqual(responses.map(() => ({ status: 200, headers: {} })));
      expect(await counterKeys()).toEqual([keyOf(GLOBAL_BUCKET)]);
    },
  );
});

describe('public API: the auth buckets', () => {
  it('counts POST /auth/login and POST /auth/register in one credentials bucket, stricter than the global one', async () => {
    const testApp = await readyApp();

    const login = await send(testApp, { method: 'POST', url: '/auth/login' });
    const register = await send(testApp, { method: 'POST', url: '/auth/register' });
    const over = await send(testApp, { method: 'POST', url: '/auth/login' });
    const catalog = await send(testApp, { method: 'GET', url: '/products' });

    expect([login, register, over, catalog].map(summary)).toEqual([
      { status: 400, headers: counting(CREDENTIALS_MAX, CREDENTIALS_MAX - 1) },
      { status: 400, headers: counting(CREDENTIALS_MAX, CREDENTIALS_MAX - 2) },
      { status: 429, headers: exceeded(CREDENTIALS_MAX) },
      { status: 200, headers: counting(GLOBAL_MAX, GLOBAL_MAX - 1) },
    ]);
    expect(over.json()).toMatchObject({ status: 429, code: 'RATE_LIMITED', instance: '/auth/login' });
    expect(await counterKeys()).toEqual([keyOf(LOGIN_BUCKET), keyOf(GLOBAL_BUCKET)]);
    expect(await (await inspector).get(keyOf(LOGIN_BUCKET))).toBe('3');
  });

  it('counts POST /auth/refresh and POST /auth/logout in a session bucket of their own', async () => {
    const testApp = await readyApp();
    await sendTimes(testApp, CREDENTIALS_MAX + 1, { method: 'POST', url: '/auth/register' });

    const session = [
      await send(testApp, { method: 'POST', url: '/auth/refresh' }),
      await send(testApp, { method: 'POST', url: '/auth/logout' }),
      await send(testApp, { method: 'POST', url: '/auth/refresh' }),
      await send(testApp, { method: 'POST', url: '/auth/logout' }),
    ];

    expect(session.map(summary)).toEqual([
      { status: 400, headers: counting(SESSION_MAX, SESSION_MAX - 1) },
      { status: 400, headers: counting(SESSION_MAX, SESSION_MAX - 2) },
      { status: 400, headers: counting(SESSION_MAX, SESSION_MAX - 3) },
      { status: 429, headers: exceeded(SESSION_MAX) },
    ]);
    expect(await counterKeys()).toEqual([keyOf(LOGIN_BUCKET), keyOf(TOKEN_BUCKET)]);
  });

  it('lets a client over the global limit still log in', async () => {
    const testApp = await readyApp();
    await sendTimes(testApp, GLOBAL_MAX + 1, { method: 'GET', url: '/products' });

    const login = await send(testApp, { method: 'POST', url: '/auth/login' });

    expect(summary(login)).toEqual({ status: 400, headers: counting(CREDENTIALS_MAX, CREDENTIALS_MAX - 1) });
  });
});

describe('public API: the client IP', () => {
  async function statusesFrom(testApp: PublicApiTestApp, forwardedFor: readonly string[]): Promise<number[]> {
    const statuses: number[] = [];
    for (const client of forwardedFor) {
      const response = await testApp.app.inject({
        method: 'GET',
        url: '/products',
        remoteAddress: PROXY_IP,
        headers: { 'x-forwarded-for': client },
      });
      statuses.push(response.statusCode);
    }
    return statuses;
  }

  const CLIENTS = ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4'];

  it('ignores X-Forwarded-For by default: the proxy address is the one client', async () => {
    const statuses = await statusesFrom(await readyApp(), CLIENTS);

    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(await counterKeys()).toEqual([keyOf(GLOBAL_BUCKET, PROXY_IP)]);
  });

  it('takes the client from X-Forwarded-For of a trusted proxy', async () => {
    const statuses = await statusesFrom(await readyApp({ trustProxy: [PROXY_IP] }), CLIENTS);

    expect(statuses).toEqual([200, 200, 200, 200]);
    expect(await counterKeys()).toEqual(CLIENTS.map((client) => keyOf(GLOBAL_BUCKET, client)));
  });
});

describe('public API: across instances and without Redis', () => {
  it('holds the global limit across two instances on one Redis', async () => {
    const first = await readyApp();
    const second = await readyApp();

    const statuses = [
      (await send(first, { method: 'GET', url: '/products' })).statusCode,
      (await send(second, { method: 'GET', url: '/products' })).statusCode,
      (await send(first, { method: 'GET', url: '/products' })).statusCode,
      (await send(second, { method: 'GET', url: '/products' })).statusCode,
    ];

    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(await (await inspector).get(keyOf(GLOBAL_BUCKET))).toBe('4');
  });

  it('fails open while Redis is on a closed port: serves past every limit and logs one warning', async () => {
    const testApp = await downApp();

    const catalog = await sendTimes(testApp, GLOBAL_MAX + 2, { method: 'GET', url: '/products' });
    const logins = await sendTimes(testApp, CREDENTIALS_MAX + 2, { method: 'POST', url: '/auth/login' });

    expect(catalog.map((response) => response.statusCode)).toEqual(catalog.map(() => 200));
    expect(logins.map((response) => response.statusCode)).toEqual(logins.map(() => 400));
    const warnings = testApp.logLines().filter((line) => line['msg'] === RATE_LIMIT_UNAVAILABLE_MESSAGE);
    expect(warnings).toEqual([expect.objectContaining({ level: LEVEL_WARN, suppressed: 0 })]);
  });
});
