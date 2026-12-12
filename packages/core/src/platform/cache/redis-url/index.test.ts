import { describe, expect, it } from 'vitest';
import { RedisUrl } from '../../../index.ts';
import { LOCAL_REDIS_URL } from '../../../testing/env/index.ts';

describe('RedisUrl schema', () => {
  it.each([
    { title: 'redis with port and db', value: 'redis://h:1/0' },
    { title: 'rediss without port', value: 'rediss://h' },
    { title: 'the local dev URL', value: LOCAL_REDIS_URL },
  ])('accepts $title and returns the value unchanged', ({ value }) => {
    // Act
    const result = RedisUrl.safeParse(value);

    // Assert
    expect(result).toEqual({ success: true, data: value });
  });

  it.each([
    { title: 'http scheme', value: 'http://h' },
    { title: 'empty string', value: '' },
    { title: 'host:port without a scheme', value: 'localhost:6380' },
    { title: 'a scheme that only starts with redis', value: 'redisx://h' },
    { title: 'a scheme with too many s', value: 'redisss://h' },
  ])('rejects $title as an invalid URL', ({ value }) => {
    // Act
    const result = RedisUrl.safeParse(value);

    // Assert
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => ({ code: issue.code, path: issue.path }))).toEqual([
      { code: 'invalid_format', path: [] },
    ]);
  });
});
