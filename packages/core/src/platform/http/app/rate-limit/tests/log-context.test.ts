import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { REQUEST_ID_LOG_KEY } from '../../../../logger/log-context/index.ts';
import { observeSlowRedisCommands, SLOW_REDIS_COMMAND_MESSAGE } from '../../../../cache/slow-commands/index.ts';
import { LEVEL_INFO, LEVEL_WARN } from '../../../../../testing/http/log-levels/index.ts';
import { stableLogLine } from '../../../../../testing/http/log-sink/index.ts';
import {
  INJECT_CLIENT_IP,
  LIMITED_URL,
  buildRateLimitTestApp,
} from '../../../../../testing/http/rate-limit-app/index.ts';
import { flushTestRedis } from '../../../../../testing/redis/flush/index.ts';
import { openTestRedis } from '../../../../../testing/redis/open-test-redis/index.ts';
import { MS_PER_MINUTE } from '../../../../../shared/time/index.ts';
import { RATE_LIMITED_DETAIL } from '../../../errors/rate-limited-error/index.ts';
import { RATE_LIMIT_KEY_PREFIX } from '../../rate-limit-store/index.ts';
import { REQUEST_ID_HEADER } from '../../request-id/index.ts';
import { GLOBAL_BUCKET } from '../index.ts';
import type { RateLimit } from '../../../types.ts';
import type { TestApp } from '../../../../../testing/types.ts';

// Seam: the request id hook runs before the rate limiter, so the 429 line carries the request's id; the slow-command
// observer sees the limiter's Lua script as one `eval` per counted request, named by its command only.

const GLOBAL: RateLimit = { max: 1, windowMs: MS_PER_MINUTE };
const CREDENTIALS: RateLimit = { max: 1, windowMs: MS_PER_MINUTE };
/** Every command that took any time is slow: each EVAL the limiter sends is reported. */
const EVERY_COMMAND_MS = 0;

let redis: Redis;
let testApp: TestApp;
const stops: (() => void)[] = [];

beforeAll(async () => {
  redis = await openTestRedis();
});

beforeEach(async () => {
  await flushTestRedis(redis);
  testApp = buildRateLimitTestApp({ redis, global: GLOBAL, credentials: CREDENTIALS });
  await testApp.app.ready();
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await testApp.close();
});

afterAll(async () => {
  await flushTestRedis(redis);
  redis.disconnect();
});

async function sendAs(requestId: string): Promise<number> {
  const response = await testApp.app.inject({
    method: 'GET',
    url: LIMITED_URL,
    headers: { [REQUEST_ID_HEADER]: requestId },
  });
  return response.statusCode;
}

describe('rate limiting and the log context', () => {
  it('the 429 line carries the id of the refused request', async () => {
    // Act
    const statuses = [await sendAs('req-first'), await sendAs('req-over')];

    // Assert
    expect(statuses).toEqual([200, 429]);
    const refused = testApp.logLines().filter((line) => line['code'] === 'RATE_LIMITED');
    expect(refused.map((line) => [line['level'], line['msg'], line[REQUEST_ID_LOG_KEY]])).toEqual([
      [LEVEL_INFO, RATE_LIMITED_DETAIL, 'req-over'],
    ]);
  });

  it('each counted request is one slow `eval` line under its id, with no key or client IP in it', async () => {
    // Arrange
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
        command: expect.stringMatching(/^eval(sha)?$/),
        durationMs: expect.any(Number),
        msg: SLOW_REDIS_COMMAND_MESSAGE,
      })),
    );
    const text = JSON.stringify(slow);
    expect(text).not.toContain(`${RATE_LIMIT_KEY_PREFIX}${GLOBAL_BUCKET}`);
    expect(text).not.toContain(INJECT_CLIENT_IP);
  });
});
