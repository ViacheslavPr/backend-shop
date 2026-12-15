import { tracingChannel } from 'node:diagnostics_channel';
import type { CommandTraceContext } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REQUEST_ID_LOG_KEY, createLogger, createRedisClient, runWithLogContext } from '../../../index.ts';
import { LEVEL_WARN, createLogSink, stableLogLine } from '../../../testing/http/index.ts';
import { testRedisUrl } from '../../../testing/redis/index.ts';
import { redisTracker, waitReady } from '../../../testing/redis/redis/index.ts';
import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import { MAX_SLOW_THRESHOLD_MS, MIN_SLOW_THRESHOLD_MS } from '../../process/env/env-schemas/index.ts';
import { REDIS_COMMAND_TIMEOUT_MS } from '../redis-client/index.ts';
import type { LogSink } from '../../../testing/types.ts';
import { rejectionOf } from '../../../testing/rejection-of/index.ts';
import { SLOW_REDIS_COMMAND_MESSAGE, observeSlowRedisCommands } from './index.ts';

// Seam: observeSlowRedisCommands subscribes to ioredis's own tracing channel (ioredis:command) and writes one warn line
// per command that took longer than the threshold: the command name and durationMs, never its key or arguments, under
// the caller's request id.

/** Low, so BLPOP blocking for twice this leaves REDIS_COMMAND_TIMEOUT_MS ample room on a loaded machine. */
const THRESHOLD_MS = 25;
/** BLPOP on an empty list blocks for its timeout: twice the threshold, well under REDIS_COMMAND_TIMEOUT_MS. */
const BLOCK_SECONDS = (2 * THRESHOLD_MS) / MS_PER_SECOND;
const KEY_MARKER = 'slow-commands:key-never-logged';
/**
 * The multi() test's own key, never KEY_MARKER: a string left there would make the BLPOP tests fail with WRONGTYPE on
 * the next run against the same Redis. A string left under this key is harmless: the next SET overwrites it.
 */
const MULTI_KEY = 'slow-commands:multi';
/** The highest threshold the env allows: no command in a test takes that long, so nothing can be logged. */
const NEVER_SLOW_MS = MAX_SLOW_THRESHOLD_MS;
/** The lowest threshold the env allows: every command that took any time at all is slow. */
const EVERY_COMMAND_MS = MIN_SLOW_THRESHOLD_MS;
/** BLPOP blocking past the client's command timeout: ioredis rejects it at REDIS_COMMAND_TIMEOUT_MS. */
const PAST_COMMAND_TIMEOUT_SECONDS = (2 * REDIS_COMMAND_TIMEOUT_MS) / MS_PER_SECOND;

/** ioredis starts its timeout timer just before the trace starts, and Node timers may fire up to 1 ms early. */
const TIMER_TOLERANCE_MS = 1;

const clients = redisTracker();
const stops: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const stop of stops.splice(0)) stop();
  clients.releaseAll();
});

async function observedClient(
  sink: LogSink,
  thresholdMs: number = THRESHOLD_MS,
): Promise<ReturnType<typeof createRedisClient>> {
  const log = createLogger({ service: 'redis-test', level: 'info', destination: sink.destination });
  const redis = clients.track(createRedisClient(testRedisUrl, log));
  // Observed from ready on: the connection's own commands (SELECT, INFO) are not what these tests send, and a loaded
  // machine can make them slow.
  await waitReady(redis);
  stops.push(observeSlowRedisCommands({ log, thresholdMs }));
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

  it('commands under the threshold write nothing', async () => {
    // Arrange
    const sink = createLogSink();
    const redis = await observedClient(sink, NEVER_SLOW_MS);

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

  it('a command that fails at the client command timeout is reported too, with the time it waited', async () => {
    // Arrange
    const sink = createLogSink();
    const redis = await observedClient(sink);

    // Act
    const error = await rejectionOf(redis.blpop(KEY_MARKER, PAST_COMMAND_TIMEOUT_SECONDS));

    // Assert
    expect(error).toHaveProperty('message', 'Command timed out');
    const lines = sink.logLines().filter((line) => line['msg'] === SLOW_REDIS_COMMAND_MESSAGE);
    expect(lines.map((line) => line['command'])).toEqual(['blpop']);
    expect(lines[0]?.['durationMs']).toBeGreaterThanOrEqual(REDIS_COMMAND_TIMEOUT_MS - TIMER_TOLERANCE_MS);
  });

  it('a multi() transaction is reported one command at a time', async () => {
    // Arrange
    const sink = createLogSink();
    const redis = await observedClient(sink, EVERY_COMMAND_MS);

    // Act
    await redis.multi().set(MULTI_KEY, 'v').get(MULTI_KEY).exec();

    // Assert
    const commands = sink.logLines().map((line) => line['command']);
    expect(commands).toEqual(['multi', 'set', 'get', 'exec']);
  });
});

describe('observeSlowRedisCommands threshold boundary', () => {
  // The channel ioredis publishes on, driven by hand with a controlled clock: the comparison alone, no timing.
  const channel = tracingChannel<CommandTraceContext>('ioredis:command');

  function commandTaking(durationMs: number, thresholdMs: number): readonly unknown[] {
    const sink = createLogSink();
    const log = createLogger({ service: 'redis-test', level: 'info', destination: sink.destination });
    stops.push(observeSlowRedisCommands({ log, thresholdMs }));
    // A whole-millisecond start: with a fractional one, (start + 25) - start can come out a hair over 25 in floating
    // point (1000.84 does), and the boundary test would fail about once in a thousand runs.
    const startMs = Math.round(performance.now());
    const now = vi.spyOn(performance, 'now').mockReturnValue(startMs);
    const command: CommandTraceContext = {
      command: 'get',
      args: ['k'],
      database: 0,
      serverAddress: 'h',
      serverPort: 1,
    };
    channel.start.publish(command);
    now.mockReturnValue(startMs + durationMs);
    channel.asyncEnd.publish(command);
    now.mockRestore();
    return sink.logLines().map(stableLogLine);
  }

  it('a command that took exactly the threshold is not slow', () => {
    expect(commandTaking(THRESHOLD_MS, THRESHOLD_MS)).toEqual([]);
  });

  it('a command one millisecond over the threshold is, logged by name only', () => {
    expect(commandTaking(THRESHOLD_MS + 1, THRESHOLD_MS)).toEqual([
      {
        level: LEVEL_WARN,
        service: 'redis-test',
        command: 'get',
        durationMs: THRESHOLD_MS + 1,
        msg: SLOW_REDIS_COMMAND_MESSAGE,
      },
    ]);
  });
});
