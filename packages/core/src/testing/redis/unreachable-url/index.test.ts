import { describe, expect, it } from 'vitest';
import { LOOPBACK } from '../../http/free-port/index.ts';
import { testRedisUrl } from '../test-env/index.ts';
import { redisUrlOnPort, unreachableRedisUrl } from './index.ts';

describe('redisUrlOnPort', () => {
  it('keeps the scheme, credentials and the test database index and changes only host and port', () => {
    const url = new URL(redisUrlOnPort(1));
    const test = new URL(testRedisUrl);

    expect({ host: url.hostname, port: url.port }).toEqual({ host: LOOPBACK, port: '1' });
    expect([url.protocol, url.username, url.password, url.pathname]).toEqual([
      test.protocol,
      test.username,
      test.password,
      test.pathname,
    ]);
  });
});

describe('unreachableRedisUrl', () => {
  it('points at a port other than the test Redis one, on the same database index', async () => {
    const url = new URL(await unreachableRedisUrl());

    expect(url.port).not.toBe(new URL(testRedisUrl).port);
    expect(url.pathname).toBe(new URL(testRedisUrl).pathname);
  });
});
