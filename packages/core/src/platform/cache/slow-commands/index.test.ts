import { afterEach, describe, expect, it } from 'vitest';
import { REQUEST_ID_LOG_KEY, createLogger, createRedisClient, runWithLogContext } from '../../../index.ts';
import { LEVEL_WARN, createLogSink, stableLogLine } from '../../../testing/http/index.ts';
import { testRedisUrl } from '../../../testing/redis/index.ts';
import { redisTracker, waitReady } from '../../../testing/redis/redis/index.ts';
import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import type { LogSink } from '../../../testing/types.ts';
import { SLOW_REDIS_COMMAND_MESSAGE, observeSlowRedisCommands } from './index.ts';

// Seam: observeSlowRedisCommands subscribes to ioredis's own tracing channel (ioredis:command) and writes one warn line
// per command that took longer than the threshold: the command name and durationMs, never its key or arguments, under
// the caller's request id.

const THRESHOLD_MS = 50;
/** BLPOP on an empty list blocks for its timeout: twice the threshold, still under REDIS_COMMAND_TIMEOUT_MS. */
const BLOCK_SECONDS = (2 * THRESHOLD_MS) / MS_PER_SECOND;
const KEY_MARKER = 'slow-commands:key-never-logged';

const clients = redisTracker();
const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  clients.releaseAll();
});

async function observedClient(sink: LogSink): Promise<ReturnType<typeof createRedisClient>> {
  const log = createLogger({ service: 'redis-test', level: 'info', destination: sink.destination });
  const redis = clients.track(createRedisClient(testRedisUrl, log));
  // Observed from ready on: the connection's own commands (SELECT, INFO) are not what these tests send, and a loaded
  // machine can make them slow.
  await waitReady(redis);
  stops.push(observeSlowRedisCommands({ log, thresholdMs: THRESHOLD_MS }));
  return redis;
}

describe('observeSlowRedisCommands', () => {
  it('logs a command over the threshold at warn with its name and durationMs, not its key, under the request id', async () => {
    // Arrange
    const sink = createLogSink();
    const redis = await observedClient(sink);

    // Act
    await runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-slow-redis' }, async () =>
      redis.blpop(KEY_MARKER, BLOCK_SECONDS),
    );

    // Assert
    const lines = sink.logLines();
    expect(lines.map(stableLogLine)).toEqual([
      {
        level: LEVEL_WARN,
        service: 'redis-test',
        [REQUEST_ID_LOG_KEY]: 'req-slow-redis',
        command: 'blpop',
        durationMs: expect.any(Number),
        msg: SLOW_REDIS_COMMAND_MESSAGE,
      },
    ]);
    expect(lines[0]?.['durationMs']).toBeGreaterThanOrEqual(2 * THRESHOLD_MS);
    expect(JSON.stringify(lines)).not.toContain(KEY_MARKER);
  });

  it('a command under the threshold writes nothing', async () => {
    // Arrange
    const sink = createLogSink();
    const redis = await observedClient(sink);

    // Act
    await redis.ping();
    await redis.get(KEY_MARKER);

    // Assert
    expect(sink.logLines()).toEqual([]);
  });

  it('after the returned stop() a slow command writes nothing', async () => {
    // Arrange
    const sink = createLogSink();
    const redis = await observedClient(sink);
    for (const stop of stops.splice(0)) stop();

    // Act
    await redis.blpop(KEY_MARKER, BLOCK_SECONDS);

    // Assert
    expect(sink.logLines()).toEqual([]);
  });
});
