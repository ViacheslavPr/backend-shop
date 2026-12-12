import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { freePort } from '@orders/core/testing';
import { createRedisClient } from '../../../index.ts';
import { testRedisUrl } from '../../../testing/redis/index.ts';
import { recordingLog, rejectionOf, waitReady } from '../../../testing/redis/redis/index.ts';

const opened: Redis[] = [];
afterEach(() => {
  for (const redis of opened.splice(0)) {
    redis.disconnect();
  }
});

function track(redis: Redis): Redis {
  opened.push(redis);
  return redis;
}

function retryDelay(redis: Redis, attempt: number): unknown {
  const strategy = redis.options.retryStrategy;
  if (strategy === undefined || strategy === null) {
    throw new Error('retryStrategy is not configured');
  }
  return strategy(attempt);
}

describe('createRedisClient options', () => {
  it('sets fail-fast options from the spec', () => {
    // Arrange
    const redis = track(createRedisClient(testRedisUrl, recordingLog()));

    // Assert
    expect(redis.options).toMatchObject({
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: 200,
      connectTimeout: 1000,
    });
  });

  it.each([
    { attempt: 1, delay: 200 },
    { attempt: 5, delay: 1000 },
    { attempt: 10, delay: 2000 },
    { attempt: 11, delay: 2000 },
    { attempt: 100, delay: 2000 },
  ])('retries after $delay ms on attempt $attempt (linear, capped at 2000)', ({ attempt, delay }) => {
    // Arrange
    const redis = track(createRedisClient(testRedisUrl, recordingLog()));

    // Assert
    expect(retryDelay(redis, attempt)).toBe(delay);
  });
});

describe('createRedisClient against a real Redis', () => {
  it('talks to the server it was created for', async () => {
    // Arrange
    const redis = track(createRedisClient(testRedisUrl, recordingLog()));
    await waitReady(redis);

    // Act
    const reply = await redis.ping();

    // Assert
    expect(reply).toBe('PONG');
  });
});

describe('createRedisClient when Redis is unreachable', () => {
  it('fails a command immediately instead of queueing it', async () => {
    // Arrange
    const redis = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, recordingLog()));
    const startedAt = performance.now();

    // Act
    const error = await rejectionOf(redis.get('k'));

    // Assert
    expect(error).toHaveProperty('message', "Stream isn't writeable and enableOfflineQueue options is false");
    expect(performance.now() - startedAt).toBeLessThan(100);
  });

  it('reports connection errors through log.warn instead of printing them', async () => {
    // Arrange
    const log = recordingLog();
    const redis = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, log));

    // Act
    await vi.waitFor(() => expect(log.entries.length).toBeGreaterThan(0));

    // Assert
    const [first] = log.entries;
    expect(first?.message).toBe('redis connection error');
    expect(first?.context).toEqual({ err: expect.objectContaining({ code: 'ECONNREFUSED' }) });
    expect(redis.status).not.toBe('ready');
  });
});
