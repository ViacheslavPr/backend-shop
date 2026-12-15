import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { freePort } from '@orders/core/testing';
import { REQUEST_ID_LOG_KEY, createLogger, createRedisClient, runWithLogContext } from '../../../index.ts';
import { LEVEL_WARN, createLogSink, stableLogLine } from '../../../testing/http/index.ts';
import { testRedisUrl } from '../../../testing/redis/index.ts';
import { recordingLog, redisTracker, waitReady } from '../../../testing/redis/redis/index.ts';
import { rejectionOf } from '../../../testing/rejection-of/index.ts';
import {
  REDIS_COMMAND_TIMEOUT_MS,
  REDIS_CONNECT_TIMEOUT_MS,
  REDIS_RECONNECT_MAX_DELAY_MS,
  REDIS_RECONNECT_STEP_MS,
} from './index.ts';

const clients = redisTracker();
const { track } = clients;
afterEach(() => {
  clients.releaseAll();
});

function retryDelay(redis: Redis, attempt: number): unknown {
  const strategy = redis.options.retryStrategy;
  if (strategy === undefined || strategy === null) {
    throw new Error('retryStrategy is not configured');
  }
  return strategy(attempt);
}

describe('createRedisClient options', () => {
  it('fails fast by the spec numbers: 200 ms per command, 1 s to connect, reconnect every 200 ms x attempt up to 2 s', () => {
    expect([
      REDIS_COMMAND_TIMEOUT_MS,
      REDIS_CONNECT_TIMEOUT_MS,
      REDIS_RECONNECT_STEP_MS,
      REDIS_RECONNECT_MAX_DELAY_MS,
    ]).toEqual([200, 1000, 200, 2000]);
  });

  it('sets fail-fast options from the spec', () => {
    // Arrange
    const redis = track(createRedisClient(testRedisUrl, recordingLog()));

    // Assert
    expect(redis.options).toMatchObject({
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
      connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    });
  });

  it.each([
    { attempt: 1, delay: REDIS_RECONNECT_STEP_MS },
    { attempt: 5, delay: 5 * REDIS_RECONNECT_STEP_MS },
    { attempt: 10, delay: REDIS_RECONNECT_MAX_DELAY_MS },
    { attempt: 11, delay: REDIS_RECONNECT_MAX_DELAY_MS },
    { attempt: 100, delay: REDIS_RECONNECT_MAX_DELAY_MS },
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

describe('createRedisClient error lines and the log context', () => {
  it("an error emitted while a request is served is logged without that request's id: the listener runs in the client's own context", async () => {
    // Arrange: the reconnect timer of a socket a request's command found dead would run inside that request's context
    const sink = createLogSink();
    const logger = createLogger({ service: 'redis-test', level: 'info', destination: sink.destination });
    const redis = track(createRedisClient(testRedisUrl, logger));
    await waitReady(redis);

    // Act
    runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-unrelated' }, () => redis.emit('error', new Error('socket gone')));

    // Assert
    expect(sink.logLines().map(stableLogLine)).toEqual([
      {
        level: LEVEL_WARN,
        service: 'redis-test',
        err: expect.objectContaining({ message: 'socket gone' }),
        msg: 'redis connection error',
      },
    ]);
  });
});
