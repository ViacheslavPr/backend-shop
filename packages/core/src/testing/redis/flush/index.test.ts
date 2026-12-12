import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { flushTestRedis, testRedisUrl } from '../index.ts';
import { UnsafeTestRedisError } from '../redis-guard/index.ts';
import { rejectionOf } from '../../rejection-of/index.ts';
import { redisTracker } from '../redis/index.ts';
import { LOCAL_REDIS_URL } from '../../env/index.ts';

const SENTINEL = 'cache-test:flush-sentinel';
const DB14_URL = 'redis://localhost:6380/14';
const DB0_URL = LOCAL_REDIS_URL;

const clients = redisTracker();
function open(url: string): Redis {
  return clients.track(new Redis(url));
}

afterEach(async () => {
  const cleaner14 = open(DB14_URL);
  await cleaner14.del(SENTINEL);
  const cleaner0 = open(DB0_URL);
  await cleaner0.del(SENTINEL);
  clients.releaseAll();
});

describe('flushTestRedis', () => {
  beforeEach(async () => {
    await open(testRedisUrl).flushdb();
  });

  it('removes every key of DB 15 and leaves DB 14 untouched (containment)', async () => {
    // Arrange
    const db15 = open(testRedisUrl);
    const db14 = open(DB14_URL);
    await db15.set('a', '1');
    await db15.set('b', '2');
    await db14.set(SENTINEL, 'keep');

    // Act
    await flushTestRedis(db15);

    // Assert
    expect(await db15.keys('*')).toEqual([]);
    expect(await db14.get(SENTINEL)).toBe('keep');
  });

  it('refuses a client connected to DB 0 and does not delete the key stored there', async () => {
    // Arrange
    const db0 = open(DB0_URL);
    await db0.set(SENTINEL, 'keep');

    // Act
    const error = await rejectionOf(flushTestRedis(db0));

    // Assert
    expect(error).toBeInstanceOf(UnsafeTestRedisError);
    expect(error).toHaveProperty('message', 'Test connection is on Redis database 0, expected 15');
    expect(await db0.get(SENTINEL)).toBe('keep');
  });

  it('refuses a client connected to DB 14 and does not delete its key', async () => {
    // Arrange
    const db14 = open(DB14_URL);
    await db14.set(SENTINEL, 'keep');

    // Act
    const error = await rejectionOf(flushTestRedis(db14));

    // Assert
    expect(error).toBeInstanceOf(UnsafeTestRedisError);
    expect(error).toHaveProperty('message', 'Test connection is on Redis database 14, expected 15');
    expect(await db14.get(SENTINEL)).toBe('keep');
  });
});
