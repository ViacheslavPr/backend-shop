import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { REQUEST_ID_LOG_KEY } from '../../../../logger/log-context/index.ts';
import { observeSlowRedisCommands, SLOW_REDIS_COMMAND_MESSAGE } from '../../../../cache/slow-commands/index.ts';
import { createRedisClient } from '../../../../cache/redis-client/index.ts';
import { LEVEL_WARN } from '../../../../../testing/http/log-levels/index.ts';
import { stableLogLine } from '../../../../../testing/http/log-sink/index.ts';
import {
  INJECT_CLIENT_IP,
  LIMITED_URL,
  buildRateLimitTestApp,
} from '../../../../../testing/http/rate-limit-app/index.ts';
import { flushTestRedis } from '../../../../../testing/redis/flush/index.ts';
import { openTestRedis } from '../../../../../testing/redis/open-test-redis/index.ts';
import { recordingLog } from '../../../../../testing/redis/redis/index.ts';
import { unreachableRedisUrl } from '../../../../../testing/redis/unreachable-url/index.ts';
import { MS_PER_MINUTE } from '../../../../../shared/time/index.ts';
import { MIN_SLOW_THRESHOLD_MS } from '../../../../process/env/env-schemas/index.ts';
import { RATE_LIMIT_KEY_PREFIX } from '../../rate-limit-store/index.ts';
import { REQUEST_ID_HEADER } from '../../request-id/index.ts';
import { GLOBAL_BUCKET, RATE_LIMIT_UNAVAILABLE_MESSAGE } from '../index.ts';
import type { RateLimit } from '../../../types.ts';
import type { TestApp } from '../../../../../testing/types.ts';

// Seam: the request id hook runs before the rate limiter, so lines the limiter writes through the root logger (not
// request.log, which binds the id by itself) carry the request's id: the fail-open warning, and the slow-command line
// of its Lua script, named `eval` only. Moving the request id hook after the limiter fails both tests.

const GLOBAL: RateLimit = { max: 1, windowMs: MS_PER_MINUTE };
const CREDENTIALS: RateLimit = { max: 1, windowMs: MS_PER_MINUTE };
/** The lowest threshold the env allows: each EVAL the limiter sends is reported. */
const EVERY_COMMAND_MS = MIN_SLOW_THRESHOLD_MS;

let redis: Redis;
let down: Redis | undefined;
let testApp: TestApp;
const stops: (() => void)[] = [];

beforeAll(async () => {
  redis = await openTestRedis();
});

beforeEach(async () => {
  await flushTestRedis(redis);
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await testApp.close();
  down?.disconnect();
  down = undefined;
});

afterAll(async () => {
  await flushTestRedis(redis);
  redis.disconnect();
});

async function appCountingIn(counter: Redis): Promise<TestApp> {
  testApp = buildRateLimitTestApp({ redis: counter, global: GLOBAL, credentials: CREDENTIALS });
  await testApp.app.ready();
  return testApp;
}

async function sendAs(requestId: string): Promise<void> {
  await testApp.app.inject({ method: 'GET', url: LIMITED_URL, headers: { [REQUEST_ID_HEADER]: requestId } });
}

describe('rate limiting inside the request log context', () => {
  it('the fail-open warning, written by the root logger, carries the id of the request whose count failed', async () => {
    // Arrange
    down = createRedisClient(await unreachableRedisUrl(), recordingLog());
    await appCountingIn(down);

    // Act
    await sendAs('req-count-failed');

    // Assert
    const warnings = testApp.logLines().filter((line) => line['msg'] === RATE_LIMIT_UNAVAILABLE_MESSAGE);
    expect(warnings.map((line) => [line['level'], line[REQUEST_ID_LOG_KEY]])).toEqual([
      [LEVEL_WARN, 'req-count-failed'],
    ]);
  });

  it('each counted request is one slow `eval` line under its id, with no key or client IP in it', async () => {
    // Arrange
    await appCountingIn(redis);
    stops.push(observeSlowRedisCommands({ log: testApp.app.log, thresholdMs: EVERY_COMMAND_MS }));

    // Act
    await sendAs('req-counted-1');
    await sendAs('req-counted-2');

    // Assert
    const slow = testApp
      .logLines()
      .filter((line) => line['msg'] === SLOW_REDIS_COMMAND_MESSAGE)
      .map(stableLogLine);
    expect(slow).toEqual(
      ['req-counted-1', 'req-counted-2'].map((requestId) => ({
        level: LEVEL_WARN,
        service: 'http-kit-test',
        [REQUEST_ID_LOG_KEY]: requestId,
        command: 'eval',
        durationMs: expect.any(Number),
        msg: SLOW_REDIS_COMMAND_MESSAGE,
      })),
    );
    const text = JSON.stringify(slow);
    expect(text).not.toContain(`${RATE_LIMIT_KEY_PREFIX}${GLOBAL_BUCKET}`);
    expect(text).not.toContain(INJECT_CLIENT_IP);
  });
});
