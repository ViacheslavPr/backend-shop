import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import { LEVEL_INFO } from '../../../../../testing/http/log-levels/index.ts';
import { buildTestApp } from '../../../../../testing/http/test-app/index.ts';
import { REQUEST_ID_LOG_KEY } from '../../../../logger/log-context/index.ts';
import { REQUEST_ID_HEADER } from '../../request-id/index.ts';

const DEEP_PATH = '/__test/deep';
const DEEP_MESSAGE = 'deep in a service';
const TURNS_HEADER = 'x-test-turns';

const testApp = buildTestApp();
const { app, rawLines, logLines } = testApp;

/**
 * Service code that knows nothing of the request: it logs through the root logger, the way a Redis client or the cache
 * does, after giving the event loop away `turns` times so concurrent requests interleave.
 */
async function deepServiceCall(log: FastifyBaseLogger, turns: number): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await nextTurn();
  }
  log.info({ turns }, DEEP_MESSAGE);
}

app.get(DEEP_PATH, async (request) => {
  await deepServiceCall(app.log, Number(request.headers[TURNS_HEADER] ?? '0'));
  return { ok: true };
});

async function getDeep(requestId: string, turns = 0): Promise<string | undefined> {
  const response = await app.inject({
    method: 'GET',
    url: DEEP_PATH,
    headers: { [REQUEST_ID_HEADER]: requestId, [TURNS_HEADER]: String(turns) },
  });
  const echoed = response.headers[REQUEST_ID_HEADER];
  return typeof echoed === 'string' ? echoed : undefined;
}

function deepLines(): ReturnType<typeof logLines> {
  return logLines().filter((line) => line['msg'] === DEEP_MESSAGE);
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(() => {
  rawLines.length = 0;
});

afterAll(async () => {
  await testApp.close();
});

describe('request id in lines written outside request.log', () => {
  it('a root-logger line written deep in a service carries the id of the request it serves', async () => {
    const echoed = await getDeep('deep-1', 2);

    expect(echoed).toBe('deep-1');
    expect(deepLines()).toEqual([
      expect.objectContaining({
        service: 'http-kit-test',
        turns: 2,
        [REQUEST_ID_LOG_KEY]: 'deep-1',
        msg: DEEP_MESSAGE,
      }),
    ]);
  });

  it('two concurrent requests keep their own ids, even when the first finishes last', async () => {
    const [slow, fast] = await Promise.all([getDeep('slow-req', 5), getDeep('fast-req', 0)]);

    expect([slow, fast]).toEqual(['slow-req', 'fast-req']);
    expect(deepLines().map((line) => [line['turns'], line[REQUEST_ID_LOG_KEY]])).toEqual([
      [0, 'fast-req'],
      [5, 'slow-req'],
    ]);
  });

  it('a line written after the request, outside it, carries no request id', async () => {
    await getDeep('finished-req');
    rawLines.length = 0;

    app.log.info('outside any request');

    expect(logLines()).toEqual([
      { level: LEVEL_INFO, time: expect.any(String), service: 'http-kit-test', msg: 'outside any request' },
    ]);
  });
});

describe('one field name on every line of a request', () => {
  it("Fastify's own lines and the service line all carry requestId exactly once, and no reqId", async () => {
    await getDeep('one-field');

    const lines = logLines();
    expect(lines.map((line) => line['msg'])).toEqual(['incoming request', DEEP_MESSAGE, 'request completed']);
    expect(lines.map((line) => line[REQUEST_ID_LOG_KEY])).toEqual(['one-field', 'one-field', 'one-field']);
    expect(lines.filter((line) => 'reqId' in line)).toEqual([]);
    expect(
      rawLines
        .join('')
        .split('\n')
        .filter((raw) => raw !== '')
        .map((raw) => raw.split(`"${REQUEST_ID_LOG_KEY}"`).length - 1),
    ).toEqual([1, 1, 1]);
  });
});
