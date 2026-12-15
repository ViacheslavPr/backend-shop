import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import type { Redis } from 'ioredis';
import { LIMITED_URL, TEST_PROXY_IP, buildRateLimitTestApp } from '../../../../../testing/http/rate-limit-app/index.ts';
import { flushTestRedis } from '../../../../../testing/redis/flush/index.ts';
import { openTestRedis } from '../../../../../testing/redis/open-test-redis/index.ts';
import { MS_PER_MINUTE } from '../../../../../shared/time/index.ts';
import { RATE_LIMIT_KEY_PREFIX } from '../../rate-limit-store/index.ts';
import { GLOBAL_BUCKET } from '../index.ts';
import type { RateLimit } from '../../../types.ts';
import type { TestApp } from '../../../../../testing/types.ts';

const GLOBAL: RateLimit = { max: 2, windowMs: MS_PER_MINUTE };
const CREDENTIALS: RateLimit = { max: 1, windowMs: MS_PER_MINUTE };
// Documentation ranges (RFC 5737, RFC 3849): never a real client.
const PROXY_IP = TEST_PROXY_IP;
// Not in the trusted list: a client talking to the app directly.
const DIRECT_PEER = '198.51.100.20';
const CLIENT_A = '203.0.113.1';
const CLIENT_B = '203.0.113.2';

let redis: Redis;
const apps: TestApp[] = [];

beforeAll(async () => {
  redis = await openTestRedis();
});

beforeEach(async () => {
  await flushTestRedis(redis);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((testApp) => testApp.close()));
});

afterAll(async () => {
  await flushTestRedis(redis);
  redis.disconnect();
});

async function readyApp(trustProxy?: readonly string[]): Promise<TestApp['app']> {
  const testApp = buildRateLimitTestApp({ redis, global: GLOBAL, credentials: CREDENTIALS, trustProxy });
  apps.push(testApp);
  await testApp.app.ready();
  return testApp.app;
}

async function statusesOf(
  app: TestApp['app'],
  requests: readonly { remoteAddress: string; forwardedFor?: string }[],
): Promise<number[]> {
  const statuses: number[] = [];
  for (const { remoteAddress, forwardedFor } of requests) {
    const headers = forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor };
    const response: LightMyRequestResponse = await app.inject({
      method: 'GET',
      url: LIMITED_URL,
      remoteAddress,
      headers,
    });
    statuses.push(response.statusCode);
  }
  return statuses;
}

function keyOf(ip: string): string {
  return `${RATE_LIMIT_KEY_PREFIX}${GLOBAL_BUCKET}:${ip}`;
}

describe('registerRateLimit: the client is its IP', () => {
  it('gives two client addresses independent counters', async () => {
    const app = await readyApp();

    const statuses = await statusesOf(app, [
      { remoteAddress: CLIENT_A },
      { remoteAddress: CLIENT_A },
      { remoteAddress: CLIENT_A },
      { remoteAddress: CLIENT_B },
    ]);

    expect(statuses).toEqual([200, 200, 429, 200]);
    expect((await redis.keys('*')).toSorted()).toEqual([keyOf(CLIENT_A), keyOf(CLIENT_B)]);
    expect([await redis.get(keyOf(CLIENT_A)), await redis.get(keyOf(CLIENT_B))]).toEqual(['3', '1']);
  });

  it('puts the addresses of one /64 IPv6 network in one counter, as the plugin does by default', async () => {
    const app = await readyApp();

    const statuses = await statusesOf(app, [
      { remoteAddress: '2001:db8::1' },
      { remoteAddress: '2001:db8::2' },
      { remoteAddress: '2001:db8:0:0:ffff::3' },
    ]);

    expect(statuses).toEqual([200, 200, 429]);
    expect(await redis.keys('*')).toEqual([keyOf('2001:db8::')]);
  });
});

describe('registerRateLimit: X-Forwarded-For', () => {
  it('is ignored when no proxy is trusted: a client cannot pick a new counter by sending it', async () => {
    const app = await readyApp([]);

    const statuses = await statusesOf(app, [
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_A },
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_B },
      { remoteAddress: PROXY_IP, forwardedFor: '198.51.100.7' },
    ]);

    expect(statuses).toEqual([200, 200, 429]);
    expect(await redis.keys('*')).toEqual([keyOf(PROXY_IP)]);
  });

  it('is ignored by default, as with no trusted proxy', async () => {
    const app = await readyApp();

    const statuses = await statusesOf(app, [
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_A },
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_B },
      { remoteAddress: PROXY_IP, forwardedFor: '198.51.100.7' },
    ]);

    expect(statuses).toEqual([200, 200, 429]);
    expect(await redis.keys('*')).toEqual([keyOf(PROXY_IP)]);
  });

  it('names the client behind a trusted proxy: clients behind one proxy get counters of their own', async () => {
    const app = await readyApp([PROXY_IP]);

    const statuses = await statusesOf(app, [
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_A },
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_A },
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_A },
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_B },
    ]);

    expect(statuses).toEqual([200, 200, 429, 200]);
    expect((await redis.keys('*')).toSorted()).toEqual([keyOf(CLIENT_A), keyOf(CLIENT_B)]);
  });

  it('takes the entry the trusted proxy appended, never one the client wrote in front of it', async () => {
    const app = await readyApp([PROXY_IP]);

    const statuses = await statusesOf(
      app,
      ['10.9.9.1', '10.9.9.2', '10.9.9.3'].map((spoofed) => ({
        remoteAddress: PROXY_IP,
        forwardedFor: `${spoofed}, ${CLIENT_A}`,
      })),
    );

    expect(statuses).toEqual([200, 200, 429]);
    expect(await redis.keys('*')).toEqual([keyOf(CLIENT_A)]);
  });

  it('ignores X-Forwarded-For from a peer that is not a trusted proxy', async () => {
    const app = await readyApp([PROXY_IP]);

    const statuses = await statusesOf(
      app,
      [CLIENT_A, CLIENT_B, '198.51.100.7'].map((forwardedFor) => ({ remoteAddress: DIRECT_PEER, forwardedFor })),
    );

    expect(statuses).toEqual([200, 200, 429]);
    expect(await redis.keys('*')).toEqual([keyOf(DIRECT_PEER)]);
  });

  it('trusts a whole network of proxies given in CIDR', async () => {
    const app = await readyApp(['192.0.2.0/24']);

    const statuses = await statusesOf(app, [
      { remoteAddress: PROXY_IP, forwardedFor: CLIENT_A },
      { remoteAddress: '192.0.2.11', forwardedFor: CLIENT_A },
      { remoteAddress: '192.0.2.12', forwardedFor: CLIENT_A },
    ]);

    expect(statuses).toEqual([200, 200, 429]);
    expect(await redis.keys('*')).toEqual([keyOf(CLIENT_A)]);
  });
});
