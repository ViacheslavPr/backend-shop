import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { API_KEY_HEADER } from '@orders/contracts';
import { RATE_LIMIT_WINDOW_MS } from '@orders/core/http';
import type { RateLimit } from '@orders/core/http';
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
import { TEST_API_KEY } from '../../testing/api-key/index.ts';
import { buildTestApp } from '../../testing/build-test-app/index.ts';
import type { PrivateApiTestApp, PrivateApiTestAppOverrides } from '../../testing/types.ts';

// Small, so the limit is reached in a few requests; production reads 300 from the config.
const LIMIT: RateLimit = { max: 3, windowMs: RATE_LIMIT_WINDOW_MS };
const WINDOW_SECONDS = String(RATE_LIMIT_WINDOW_MS / MS_PER_SECOND);
const GLOBAL_KEY = `${RATE_LIMIT_KEY_PREFIX}${GLOBAL_BUCKET}:${INJECT_CLIENT_IP}`;
const LIMIT_HEADERS = ['retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'] as const;
const KEYED = { [API_KEY_HEADER]: TEST_API_KEY };
const PROXY_IP = TEST_PROXY_IP;

const apps: PrivateApiTestApp[] = [];
const inspector: Promise<RedisClient> = openTestRedis();

async function buildReady(overrides: PrivateApiTestAppOverrides): Promise<PrivateApiTestApp> {
  const testApp = buildTestApp({ rateLimit: LIMIT, ...overrides });
  apps.push(testApp);
  await testApp.app.ready();
  return testApp;
}

// The fail-fast client drops commands until it is connected: a request before that would be served uncounted.
async function readyApp(overrides: PrivateApiTestAppOverrides = {}): Promise<PrivateApiTestApp> {
  const testApp = await buildReady(overrides);
  await testApp.flushRedis();
  return testApp;
}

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

async function sendTimes(
  testApp: PrivateApiTestApp,
  times: number,
  request: { readonly url: string; readonly headers?: Record<string, string> },
): Promise<LightMyRequestResponse[]> {
  const responses: LightMyRequestResponse[] = [];
  for (let sent = 0; sent < times; sent += 1) responses.push(await testApp.app.inject({ method: 'GET', ...request }));
  return responses;
}

function summary(response: LightMyRequestResponse): { status: number; headers: Record<string, unknown> } {
  const headers = Object.fromEntries(
    LIMIT_HEADERS.filter((name) => name in response.headers).map((name) => [name, response.headers[name]]),
  );
  return { status: response.statusCode, headers };
}

function counting(remaining: number): Record<string, string> {
  return {
    'x-ratelimit-limit': String(LIMIT.max),
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-reset': WINDOW_SECONDS,
  };
}

const EXCEEDED = { ...counting(0), 'retry-after': WINDOW_SECONDS };

describe('private API: one limit per client IP', () => {
  it('serves N keyed requests, then answers 429 RATE_LIMITED in the problem+json shape of every error', async () => {
    const testApp = await readyApp();

    const served = await sendTimes(testApp, LIMIT.max, { url: '/orders?status=CREATED', headers: KEYED });
    const over = await testApp.app.inject({
      method: 'GET',
      url: '/orders?status=CREATED',
      headers: { ...KEYED, 'x-request-id': 'too-many' },
    });

    expect(served.map(summary)).toEqual([
      { status: 200, headers: counting(2) },
      { status: 200, headers: counting(1) },
      { status: 200, headers: counting(0) },
    ]);
    expect(summary(over)).toEqual({ status: 429, headers: EXCEEDED });
    expect(over.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(over.json()).toEqual({
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      code: 'RATE_LIMITED',
      detail: RATE_LIMITED_DETAIL,
      instance: '/orders',
      requestId: 'too-many',
    });
    expect(await counterKeys()).toEqual([GLOBAL_KEY]);
    expect(await (await inspector).get(GLOBAL_KEY)).toBe('4');
  });

  it('counts a wrong key before the key check, so guessing keys is limited too: request N+1 is 429, not 401', async () => {
    const testApp = await readyApp();

    const refused = await sendTimes(testApp, LIMIT.max, {
      url: '/orders?status=CREATED',
      headers: { [API_KEY_HEADER]: 'wrong' },
    });
    const over = await testApp.app.inject({
      method: 'GET',
      url: '/orders?status=CREATED',
      headers: { [API_KEY_HEADER]: 'wrong' },
    });

    expect(refused.map(summary)).toEqual([
      { status: 401, headers: counting(2) },
      { status: 401, headers: counting(1) },
      { status: 401, headers: counting(0) },
    ]);
    expect(summary(over)).toEqual({ status: 429, headers: EXCEEDED });
  });

  it.each([
    { url: '/health', headers: {} },
    { url: '/ready', headers: {} },
  ])('never limits GET $url, and keeps no counter for it', async (request) => {
    const testApp = await readyApp();
    await sendTimes(testApp, LIMIT.max + 1, { url: '/orders?status=CREATED', headers: KEYED });

    const responses = await sendTimes(testApp, LIMIT.max + 1, request);

    expect(responses.map(summary)).toEqual(responses.map(() => ({ status: 200, headers: {} })));
    expect(await counterKeys()).toEqual([GLOBAL_KEY]);
  });

  // /openapi.json sits behind the key, so it is counted like any keyed route: an exemption would let a client guess keys
  // there without limit.
  it('counts GET /openapi.json, keyed or not, in the global bucket', async () => {
    const testApp = await readyApp();

    const responses = await sendTimes(testApp, LIMIT.max, { url: '/openapi.json', headers: {} });
    const over = await testApp.app.inject({ method: 'GET', url: '/openapi.json', headers: KEYED });

    expect(responses.map((response) => response.statusCode)).toEqual(responses.map(() => 401));
    expect(summary(over)).toEqual({ status: 429, headers: EXCEEDED });
    expect(await counterKeys()).toEqual([GLOBAL_KEY]);
  });

  it('takes the client from X-Forwarded-For of a trusted proxy only', async () => {
    const trusting = await readyApp({ trustProxy: [PROXY_IP] });
    const clients = ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4'];

    const statuses: number[] = [];
    for (const client of clients) {
      const response = await trusting.app.inject({
        method: 'GET',
        url: '/orders?status=CREATED',
        remoteAddress: PROXY_IP,
        headers: { ...KEYED, 'x-forwarded-for': client },
      });
      statuses.push(response.statusCode);
    }

    expect(statuses).toEqual([200, 200, 200, 200]);
    expect(await counterKeys()).toEqual(clients.map((client) => `${RATE_LIMIT_KEY_PREFIX}${GLOBAL_BUCKET}:${client}`));
  });

  it('fails open while Redis is on a closed port: serves past the limit and logs one warning', async () => {
    const testApp = await buildReady({ redisUrl: await unreachableRedisUrl() });

    const responses = await sendTimes(testApp, LIMIT.max + 2, { url: '/orders?status=CREATED', headers: KEYED });

    expect(responses.map((response) => response.statusCode)).toEqual(responses.map(() => 200));
    const warnings = testApp.logLines().filter((line) => line['msg'] === RATE_LIMIT_UNAVAILABLE_MESSAGE);
    expect(warnings).toEqual([expect.objectContaining({ level: LEVEL_WARN, suppressed: 0 })]);
  });
});
