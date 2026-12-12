import { describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { assertConnectedToDb, resolveTestRedisDb, UnsafeTestRedisError } from './index.ts';
import { testRedisUrl } from '../index.ts';
import { rejectionOf } from '../../rejection-of/index.ts';
import { LOCAL_REDIS_URL } from '../../env/index.ts';

function thrownBy(act: () => unknown): unknown {
  try {
    act();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the guard to throw, but it returned normally');
}

const DEV_URL = LOCAL_REDIS_URL;

describe('test Redis guard: TEST_REDIS_URL database index', () => {
  it.each([
    { title: 'DB 15', testUrl: 'redis://localhost:6380/15' },
    { title: 'DB 15 with a query string', testUrl: 'redis://localhost:6380/15?family=4' },
    { title: 'DB 15 over rediss', testUrl: 'rediss://localhost:6380/15' },
  ])('accepts $title and returns 15', ({ testUrl }) => {
    // Act
    const db = resolveTestRedisDb(testUrl, DEV_URL);

    // Assert
    expect(db).toBe(15);
  });

  it('accepts a test URL when REDIS_URL is not set', () => {
    // Act
    const db = resolveTestRedisDb('redis://localhost:6380/15', undefined);

    // Assert
    expect(db).toBe(15);
  });

  it.each([
    { title: 'DB 0', testUrl: 'redis://localhost:6380/0', message: 'TEST_REDIS_URL points at Redis database 0, expected 15' },
    { title: 'no path (= DB 0)', testUrl: 'redis://localhost:6380', message: 'TEST_REDIS_URL points at Redis database 0, expected 15' },
    { title: 'DB 14 (one below)', testUrl: 'redis://localhost:6380/14', message: 'TEST_REDIS_URL points at Redis database 14, expected 15' },
    { title: 'DB 16 (one above)', testUrl: 'redis://localhost:6380/16', message: 'TEST_REDIS_URL points at Redis database 16, expected 15' },
    { title: 'a non-numeric index', testUrl: 'redis://localhost:6380/abc', message: 'TEST_REDIS_URL has an invalid Redis database index "abc"' },
    { title: 'a partly numeric index', testUrl: 'redis://localhost:6380/15abc', message: 'TEST_REDIS_URL has an invalid Redis database index "15abc"' },
    { title: 'a URL that does not parse', testUrl: 'not a url', message: 'TEST_REDIS_URL is not a valid URL' },
  ])('rejects $title', ({ testUrl, message }) => {
    // Act
    const error = thrownBy(() => resolveTestRedisDb(testUrl, DEV_URL));

    // Assert
    expect(error).toBeInstanceOf(UnsafeTestRedisError);
    expect(error).toHaveProperty('message', message);
    expect(error).toHaveProperty('name', 'UnsafeTestRedisError');
  });

  it.each([
    { title: 'REDIS_URL is also DB 15', devUrl: 'redis://localhost:6380/15' },
    { title: 'REDIS_URL is DB 15 on another host spelling', devUrl: 'redis://127.0.0.1:6380/15' },
  ])('rejects when $title', ({ devUrl }) => {
    // Act
    const error = thrownBy(() => resolveTestRedisDb('redis://localhost:6380/15', devUrl));

    // Assert
    expect(error).toBeInstanceOf(UnsafeTestRedisError);
    expect(error).toHaveProperty('message', 'TEST_REDIS_URL and REDIS_URL point at the same Redis database 15');
  });

  it('accepts REDIS_URL on DB 14 (differs from 15)', () => {
    // Act
    const db = resolveTestRedisDb('redis://localhost:6380/15', 'redis://localhost:6380/14');

    // Assert
    expect(db).toBe(15);
  });

  it('rejects an invalid REDIS_URL by naming it', () => {
    // Act
    const error = thrownBy(() => resolveTestRedisDb('redis://localhost:6380/15', 'not a url'));

    // Assert
    expect(error).toBeInstanceOf(UnsafeTestRedisError);
    expect(error).toHaveProperty('message', 'REDIS_URL is not a valid URL');
  });
});

describe('test Redis guard: live connection check', () => {
  it('passes for a connection on DB 15', async () => {
    // Arrange
    const redis = new Redis(testRedisUrl);
    try {
      // Act + Assert
      await expect(assertConnectedToDb(redis, 15)).resolves.toBeUndefined();
    } finally {
      redis.disconnect();
    }
  });

  it('rejects a connection on DB 0 with the exact reason', async () => {
    // Arrange
    const redis = new Redis('redis://localhost:6380/0');
    try {
      // Act
      const error = await rejectionOf(assertConnectedToDb(redis, 15));

      // Assert
      expect(error).toBeInstanceOf(UnsafeTestRedisError);
      expect(error).toHaveProperty('message', 'Test connection is on Redis database 0, expected 15');
    } finally {
      redis.disconnect();
    }
  });

  it('rejects a connection on DB 14 (one below) with the exact reason', async () => {
    // Arrange
    const redis = new Redis('redis://localhost:6380/14');
    try {
      // Act
      const error = await rejectionOf(assertConnectedToDb(redis, 15));

      // Assert
      expect(error).toBeInstanceOf(UnsafeTestRedisError);
      expect(error).toHaveProperty('message', 'Test connection is on Redis database 14, expected 15');
    } finally {
      redis.disconnect();
    }
  });
});

describe('test Redis environment', () => {
  it('loads TEST_REDIS_URL from packages/core/.env pointing at the planned port and DB index', () => {
    // Assert
    expect(testRedisUrl).toBe('redis://localhost:6380/15');
  });
});
