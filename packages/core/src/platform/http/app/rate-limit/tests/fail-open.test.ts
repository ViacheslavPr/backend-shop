import { afterEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createRedisClient } from '../../../../cache/redis-client/index.ts';
import { LEVEL_WARN } from '../../../../../testing/http/log-levels/index.ts';
import { stableLogLine } from '../../../../../testing/http/log-sink/index.ts';
import { LIMITED_URL, LOGIN_URL, buildRateLimitTestApp } from '../../../../../testing/http/rate-limit-app/index.ts';
import { recordingLog } from '../../../../../testing/redis/redis/index.ts';
import { unreachableRedisUrl } from '../../../../../testing/redis/unreachable-url/index.ts';
import { MS_PER_MINUTE } from '../../../../../shared/time/index.ts';
import { RATE_LIMIT_UNAVAILABLE_MESSAGE } from '../index.ts';
import { REQUEST_ID_HEADER } from '../../request-id/index.ts';
import { REQUEST_ID_LOG_KEY } from '../../../../logger/log-context/index.ts';
import type { RateLimit } from '../../../types.ts';
import type { TestApp } from '../../../../../testing/types.ts';

const GLOBAL: RateLimit = { max: 2, windowMs: MS_PER_MINUTE };
const CREDENTIALS: RateLimit = { max: 1, windowMs: MS_PER_MINUTE };
const REQUESTS = 5;

let down: Redis | undefined;
let testApp: TestApp | undefined;

afterEach(async () => {
  await testApp?.close();
  down?.disconnect();
});

async function appOnClosedPort(): Promise<TestApp> {
  down = createRedisClient(await unreachableRedisUrl(), recordingLog());
  testApp = buildRateLimitTestApp({ redis: down, global: GLOBAL, credentials: CREDENTIALS });
  await testApp.app.ready();
  return testApp;
}

describe('registerRateLimit: Redis unavailable (fail open)', () => {
  it('serves every request past both limits while Redis is on a closed port', async () => {
    const { app } = await appOnClosedPort();

    const statuses: number[] = [];
    for (let sent = 0; sent < REQUESTS; sent += 1) {
      statuses.push((await app.inject({ method: 'GET', url: LIMITED_URL })).statusCode);
      statuses.push((await app.inject({ method: 'POST', url: LOGIN_URL })).statusCode);
    }

    expect(statuses).toEqual(Array.from({ length: 2 * REQUESTS }, () => 200));
  });

  it('answers with the headers the plugin writes when it skips the count: the whole limit left, reset 0', async () => {
    const { app } = await appOnClosedPort();

    const response = await app.inject({ method: 'GET', url: LIMITED_URL });

    expect(response.headers['x-ratelimit-limit']).toBe(String(GLOBAL.max));
    expect(response.headers['x-ratelimit-remaining']).toBe(String(GLOBAL.max));
    expect(response.headers['x-ratelimit-reset']).toBe('0');
    expect(response.headers['retry-after']).toBeUndefined();
  });

  it('logs one warning for a burst of failed counts, naming the cause without command or args, under the id of the first', async () => {
    const { app, logLines } = await appOnClosedPort();

    for (let sent = 0; sent < REQUESTS; sent += 1) {
      await app.inject({ method: 'GET', url: LIMITED_URL, headers: { [REQUEST_ID_HEADER]: `req-${String(sent)}` } });
    }

    const warnings = logLines()
      .filter((line) => line['level'] === LEVEL_WARN)
      .map(stableLogLine);
    expect(warnings).toEqual([
      {
        level: LEVEL_WARN,
        service: 'http-kit-test',
        // The warning is written inside the request whose count failed first; the others are only counted.
        [REQUEST_ID_LOG_KEY]: 'req-0',
        msg: RATE_LIMIT_UNAVAILABLE_MESSAGE,
        // pino's err serializer adds type and stack to the plain object toLoggableError hands it.
        err: {
          type: 'Object',
          name: 'Error',
          message: "Stream isn't writeable and enableOfflineQueue options is false",
          stack: '',
        },
        suppressed: 0,
      },
    ]);
  });
});
