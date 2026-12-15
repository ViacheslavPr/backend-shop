import { API_KEY_HEADER, TOKEN_TYPE_BEARER } from '@orders/contracts';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../index.ts';
import type { LogLevel } from '../../../index.ts';
import { LEVEL_ERROR, LEVEL_INFO, LEVEL_WARN } from '../../../testing/http/log-levels/index.ts';
import { startServiceProcess } from '../../../testing/http/service-process/index.ts';
import { TEST_PROCESS_WAIT_MS } from '../../../testing/timeouts/index.ts';
import { withTimeout } from '../../../testing/with-timeout/index.ts';
import { EXIT_FAILURE } from '../../process/lifecycle/exit-codes/index.ts';
import { REQUEST_ID_LOG_KEY, runWithLogContext } from '../log-context/index.ts';
import { LOG_LINES_ENV } from './fixtures/log-lines-env.ts';

const NOW = new Date('2026-01-02T03:04:05.678Z');
const NOW_ISO = NOW.toISOString();
const SECRET_AUTHORIZATION = `${TOKEN_TYPE_BEARER} secret`;

interface Sink {
  readonly stream: Writable;
  lines(): readonly unknown[];
  raw(): string;
}

function createSink(): Sink {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback): void {
      chunks.push(chunk.toString('utf8'));
      callback();
    },
  });
  return {
    stream,
    raw: (): string => chunks.join(''),
    lines: (): readonly unknown[] =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line): unknown => JSON.parse(line)),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv('LOG_LEVEL', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const EXIT_FIXTURE = fileURLToPath(new URL('./fixtures/exit-after-logging.ts', import.meta.url));
const EXIT_RUNS = 3;
const EXIT_LINES = 50;
const NUMBERED_LINES = Array.from({ length: EXIT_LINES }, (_, index) => index + 1);

/** The exit code of a child that logs `lines` numbered lines and exits at once, and the `line` numbers it wrote. */
async function numberedLinesAtExit(lines: number): Promise<{ code: number | null; lines: number[] }> {
  const running = startServiceProcess({
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    entry: EXIT_FIXTURE,
    env: { [LOG_LINES_ENV]: String(lines), UV_THREADPOOL_SIZE: '1' },
  });
  const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after logging');
  const written = running
    .output()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => Number(Reflect.get(Object(JSON.parse(line)), 'line')));
  return { code: exit.code, lines: written };
}

describe('log line format', () => {
  it('writes one JSON line with exactly service, level, ISO time and msg', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'public-api', destination: sink.stream });

    logger.info('hello');

    expect(sink.raw().endsWith('\n')).toBe(true);
    expect(sink.lines()).toEqual([{ level: LEVEL_INFO, time: NOW_ISO, service: 'public-api', msg: 'hello' }]);
  });

  it('merges object fields next to the standard ones', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'worker', destination: sink.stream });

    logger.warn({ orderId: 42 }, 'stuck');

    expect(sink.lines()).toEqual([{ level: LEVEL_WARN, time: NOW_ISO, service: 'worker', orderId: 42, msg: 'stuck' }]);
  });

  it('child() adds its bindings to every line and leaves the parent untouched', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'private-api', destination: sink.stream });

    logger.child({ requestId: 'r-1' }).info('inside');
    logger.info('outside');

    expect(sink.lines()).toEqual([
      { level: LEVEL_INFO, time: NOW_ISO, service: 'private-api', requestId: 'r-1', msg: 'inside' },
      { level: LEVEL_INFO, time: NOW_ISO, service: 'private-api', msg: 'outside' },
    ]);
  });
});

describe('ambient log context', () => {
  it('adds the context fields to every line written inside it, root logger and children alike', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'worker', destination: sink.stream });

    runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'r-ctx', eventId: 'e-ctx' }, () => {
      logger.info('root');
      logger.child({ op: 'read' }).warn({ key: 'k' }, 'child');
    });

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 'worker',
        [REQUEST_ID_LOG_KEY]: 'r-ctx',
        eventId: 'e-ctx',
        msg: 'root',
      },
      {
        level: LEVEL_WARN,
        time: NOW_ISO,
        service: 'worker',
        op: 'read',
        [REQUEST_ID_LOG_KEY]: 'r-ctx',
        eventId: 'e-ctx',
        key: 'k',
        msg: 'child',
      },
    ]);
  });

  it('reads what a logger binds once, not on every line: its bindings are fixed at creation', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'worker', destination: sink.stream }).child({ op: 'read' });
    const bindings = vi.spyOn(logger, 'bindings');

    runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'r-cached' }, () => {
      logger.info('first');
      logger.info('second');
      logger.info('third');
    });

    expect(bindings).toHaveBeenCalledTimes(1);
    expect(sink.lines()).toEqual(
      ['first', 'second', 'third'].map((msg) => ({
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 'worker',
        op: 'read',
        [REQUEST_ID_LOG_KEY]: 'r-cached',
        msg,
      })),
    );
  });

  it('adds nothing outside a context', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'worker', destination: sink.stream });

    runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'r-done' }, () => undefined);
    logger.info('after');

    expect(sink.lines()).toEqual([{ level: LEVEL_INFO, time: NOW_ISO, service: 'worker', msg: 'after' }]);
  });

  it('adds only the fields the context has', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'worker', destination: sink.stream });

    runWithLogContext({ eventId: 'e-only' }, () => logger.info('event'));

    expect(sink.lines()).toEqual([
      { level: LEVEL_INFO, time: NOW_ISO, service: 'worker', eventId: 'e-only', msg: 'event' },
    ]);
  });

  it('writes the request id once on a line of a logger already bound to it (no duplicate JSON key)', () => {
    const sink = createSink();
    const requestLogger = createLogger({ service: 'public-api', destination: sink.stream }).child({
      [REQUEST_ID_LOG_KEY]: 'r-bound',
    });

    runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'r-bound' }, () => requestLogger.info('bound'));

    expect(sink.raw().split(`"${REQUEST_ID_LOG_KEY}"`)).toHaveLength(2);
    expect(sink.lines()).toEqual([
      { level: LEVEL_INFO, time: NOW_ISO, service: 'public-api', [REQUEST_ID_LOG_KEY]: 'r-bound', msg: 'bound' },
    ]);
  });

  it('a field the line passes itself wins over the context', () => {
    const sink = createSink();
    const logger = createLogger({ service: 'worker', destination: sink.stream });

    runWithLogContext({ eventId: 'from-context' }, () => logger.info({ eventId: 'from-line' }, 'explicit'));

    expect(sink.raw().split('"eventId"')).toHaveLength(2);
    expect(sink.lines()).toEqual([
      { level: LEVEL_INFO, time: NOW_ISO, service: 'worker', eventId: 'from-line', msg: 'explicit' },
    ]);
  });
});

describe('redaction', () => {
  it('redacts req.headers.authorization and keeps sibling headers', () => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info({ req: { method: 'GET', headers: { authorization: SECRET_AUTHORIZATION, accept: 'json' } } }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        req: { method: 'GET', headers: { authorization: '[Redacted]', accept: 'json' } },
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain(SECRET_AUTHORIZATION);
  });

  it('redacts req.headers["x-api-key"] and keeps sibling headers', () => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info({ req: { headers: { [API_KEY_HEADER]: 'key-123', 'x-request-id': 'r-9' } } }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        req: { headers: { [API_KEY_HEADER]: '[Redacted]', 'x-request-id': 'r-9' } },
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain('key-123');
  });

  it.each(['password', 'token'])('redacts *.%s one level deep and keeps neighbours', (field) => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info({ user: { email: 'a@b.c', [field]: 'hunter2' } }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        user: { email: 'a@b.c', [field]: '[Redacted]' },
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain('hunter2');
  });

  it.each(['password', 'token'])('redacts top-level %s and keeps neighbours', (field) => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info({ login: 'bob', [field]: 'hunter2' }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        login: 'bob',
        [field]: '[Redacted]',
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain('hunter2');
  });

  it.each([
    ['refreshToken', 'body'],
    ['accessToken', 'res'],
  ])('redacts *.%s one level deep (under %s) and keeps neighbours', (field, parent) => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info({ [parent]: { userId: 7, [field]: 'jwt-secret-value' } }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        [parent]: { userId: 7, [field]: '[Redacted]' },
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain('jwt-secret-value');
  });

  it.each(['refreshToken', 'accessToken'])('redacts top-level %s and keeps neighbours', (field) => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info({ userId: 7, [field]: 'jwt-secret-value' }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        userId: 7,
        [field]: '[Redacted]',
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain('jwt-secret-value');
  });

  it('redacts accessToken and refreshToken together in one payload', () => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.info(
      { tokens: { accessToken: 'acc-secret', refreshToken: 'ref-secret', tokenType: TOKEN_TYPE_BEARER } },
      'm',
    );

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        tokens: { accessToken: '[Redacted]', refreshToken: '[Redacted]', tokenType: TOKEN_TYPE_BEARER },
        msg: 'm',
      },
    ]);
    expect(sink.raw()).not.toContain('acc-secret');
    expect(sink.raw()).not.toContain('ref-secret');
  });

  it('redacts through child loggers too', () => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream }).child({ requestId: 'r' });

    logger.info({ body: { password: 'hunter2', login: 'bob' } }, 'm');

    expect(sink.lines()).toEqual([
      {
        level: LEVEL_INFO,
        time: NOW_ISO,
        service: 's',
        requestId: 'r',
        body: { password: '[Redacted]', login: 'bob' },
        msg: 'm',
      },
    ]);
  });

  it.each([
    ['no req at all', { other: 1 }],
    ['req without headers', { req: { method: 'GET' } }],
    ['headers without secrets', { req: { headers: { accept: 'json' } } }],
    ['null req', { req: null }],
    ['empty object', {}],
  ])('does not throw and leaves the payload intact for %s', (_name, payload) => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    expect(() => logger.info(payload, 'm')).not.toThrow();

    expect(sink.lines()).toEqual([{ level: LEVEL_INFO, time: NOW_ISO, service: 's', ...payload, msg: 'm' }]);
  });
});

describe('level selection', () => {
  it('defaults to info: info is written, debug is not', () => {
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.debug('hidden');
    logger.info('shown');

    expect(sink.lines()).toEqual([{ level: LEVEL_INFO, time: NOW_ISO, service: 's', msg: 'shown' }]);
  });

  it('takes the level from LOG_LEVEL when no option is given', () => {
    vi.stubEnv('LOG_LEVEL', 'debug');
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.trace('hidden');
    logger.debug('shown');

    expect(sink.lines()).toEqual([{ level: 20, time: NOW_ISO, service: 's', msg: 'shown' }]);
  });

  it('option level wins over LOG_LEVEL (stricter option)', () => {
    vi.stubEnv('LOG_LEVEL', 'debug');
    const sink = createSink();
    const logger = createLogger({ service: 's', level: 'error', destination: sink.stream });

    logger.warn('hidden');
    logger.error('shown');

    expect(sink.lines()).toEqual([{ level: LEVEL_ERROR, time: NOW_ISO, service: 's', msg: 'shown' }]);
  });

  it('option level wins over LOG_LEVEL (looser option)', () => {
    vi.stubEnv('LOG_LEVEL', 'error');
    const sink = createSink();
    const logger = createLogger({ service: 's', level: 'trace', destination: sink.stream });

    logger.trace('shown');

    expect(sink.lines()).toEqual([{ level: 10, time: NOW_ISO, service: 's', msg: 'shown' }]);
  });

  it.each([
    ['trace', 10],
    ['debug', 20],
    ['info', 30],
    ['warn', 40],
    ['error', 50],
    ['fatal', 60],
  ] as const satisfies readonly (readonly [Exclude<LogLevel, 'silent'>, number])[])(
    'level %s writes number %i and nothing below it',
    (level, expectedNumber) => {
      const sink = createSink();
      const logger = createLogger({ service: 's', level, destination: sink.stream });
      const order = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

      for (const name of order) {
        logger[name](name);
      }

      const written = sink.lines();
      const expectedNames = order.slice(order.indexOf(level));
      expect(written).toHaveLength(expectedNames.length);
      expect(written[0]).toEqual({
        level: expectedNumber,
        time: NOW_ISO,
        service: 's',
        msg: level,
      });
    },
  );

  it('silent writes nothing, even for fatal', () => {
    const sink = createSink();
    const logger = createLogger({ service: 's', level: 'silent', destination: sink.stream });

    logger.fatal('x');
    logger.error('x');

    expect(sink.raw()).toBe('');
  });

  it("LOG_LEVEL='' behaves as unset: defaults to info", () => {
    vi.stubEnv('LOG_LEVEL', '');
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.debug('hidden');
    logger.info('shown');

    expect(sink.lines()).toEqual([{ level: LEVEL_INFO, time: NOW_ISO, service: 's', msg: 'shown' }]);
  });

  it("LOG_LEVEL=' ' (whitespace only) is still rejected as invalid", () => {
    vi.stubEnv('LOG_LEVEL', ' ');

    expect(() => createLogger({ service: 's' })).toThrow(new Error('Invalid LOG_LEVEL:  '));
  });

  it('LOG_LEVEL=silent writes nothing', () => {
    vi.stubEnv('LOG_LEVEL', 'silent');
    const sink = createSink();
    const logger = createLogger({ service: 's', destination: sink.stream });

    logger.fatal('x');

    expect(sink.raw()).toBe('');
  });
});

describe('invalid level', () => {
  it('throws the exact error for an unknown LOG_LEVEL', () => {
    vi.stubEnv('LOG_LEVEL', 'verbose');
    const sink = createSink();

    expect(() => createLogger({ service: 's', destination: sink.stream })).toThrow(
      new Error('Invalid LOG_LEVEL: verbose'),
    );
    expect(sink.raw()).toBe('');
  });

  it('is case sensitive: INFO is rejected', () => {
    vi.stubEnv('LOG_LEVEL', 'INFO');

    expect(() => createLogger({ service: 's' })).toThrow(new Error('Invalid LOG_LEVEL: INFO'));
  });

  it('does not validate LOG_LEVEL when the option level is given', () => {
    vi.stubEnv('LOG_LEVEL', 'verbose');
    const sink = createSink();

    const logger = createLogger({ service: 's', level: 'info', destination: sink.stream });
    logger.info('ok');

    expect(sink.lines()).toEqual([{ level: LEVEL_INFO, time: NOW_ISO, service: 's', msg: 'ok' }]);
  });
});

describe('default destination', () => {
  it('writes to stdout synchronously, so a process.exit right after logging loses no line and keeps their order', async () => {
    // pino's own default (sonic-boom on fd 1, sync false) leaves a write in flight on the threadpool; the exit handler's
    // synchronous flush of the queued lines then overtakes it, or the process ends before it is written.
    const runs = await Promise.all(Array.from({ length: EXIT_RUNS }, async () => numberedLinesAtExit(EXIT_LINES)));

    expect(runs).toEqual(Array.from({ length: EXIT_RUNS }, () => ({ code: EXIT_FAILURE, lines: NUMBERED_LINES })));
  });
});
