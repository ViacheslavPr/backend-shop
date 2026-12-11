import { afterEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createRedisClient } from '../../src/index.ts';
import { testRedisUrl, waitForRedisReady } from '../../src/testing/index.ts';
import { rejectionOf } from '../support/redis.ts';

const CLOSED_PORT_URL = 'redis://127.0.0.1:1/15';
const SHORT_TIMEOUT_MS = 150;

const opened: Redis[] = [];
function open(url: string): Redis {
  const redis = createRedisClient(url, { warn: () => undefined });
  opened.push(redis);
  return redis;
}

afterEach(() => {
  for (const redis of opened.splice(0)) redis.disconnect();
});

describe('waitForRedisReady', () => {
  it('resolves once the client is connected, so commands no longer fail', async () => {
    const redis = open(testRedisUrl);

    await waitForRedisReady(redis);

    expect(redis.status).toBe('ready');
    expect(await redis.ping()).toBe('PONG');
  });

  it('rejects with the client status when it never becomes ready within the timeout', async () => {
    const redis = open(CLOSED_PORT_URL);

    const error = await rejectionOf(waitForRedisReady(redis, SHORT_TIMEOUT_MS));

    expect(error).toEqual(new Error(`redis client not ready, status: ${redis.status}`));
  });
});
