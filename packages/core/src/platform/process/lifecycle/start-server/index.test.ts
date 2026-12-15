import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_ERROR,
  UUID_V4,
  canBind,
  freePort,
  isLogLine,
  killIfRunning,
  startServiceProcess,
  waitForHealth,
} from '../../../../testing/http/index.ts';
import { TEST_PROCESS_WAIT_MS } from '../../../../testing/timeouts/index.ts';
import { createTracker } from '../../../../testing/tracker/index.ts';
import { withTimeout } from '../../../../testing/with-timeout/index.ts';
import { EXIT_FAILURE, EXIT_SUCCESS } from '../exit-codes/index.ts';
import { CACHE_DISCONNECT_FAILED_MESSAGE, DATABASE_DISCONNECT_FAILED_MESSAGE } from '../shutdown/index.ts';
import { START_FAILED_MESSAGE } from './index.ts';
import { MESSAGE_LINES_ENV, numberedMessage } from './fixtures/numbered-message.ts';
import type { LogLine, ServiceProcess } from '../../../../testing/http/index.ts';
import { INVALID_ENV_HEADER } from '../../env/parse-env/index.ts';

const FIXTURE_DIR = fileURLToPath(new URL('../../../../testing/http/fixtures/service/', import.meta.url));
const CONFIG_ERROR_ENTRY = fileURLToPath(new URL('./fixtures/config-error-exit.ts', import.meta.url));
const CONFIG_ERROR_LINES = 20_000;
const DB_URL = 'postgresql://u:p@127.0.0.1:5433/never_connected';
const TOKEN = 'fixture-token-ok';
const CACHE_DISCONNECTED = 'fixture cache disconnected';
const DATABASE_DISCONNECTED = 'fixture database disconnected';
const CACHE_FAILS = { FIXTURE_CACHE_DISCONNECT_FAILS: '1' };

const processes = createTracker(killIfRunning);

afterEach(() => {
  processes.releaseAll();
});

function startFixture(env: Readonly<Record<string, string>>): ServiceProcess {
  const running = startServiceProcess({ cwd: FIXTURE_DIR, env });
  return processes.track(running);
}

async function takenPort<T>(use: (port: number) => Promise<T>): Promise<T> {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', resolve));
  try {
    const address = blocker.address();
    if (address === null || typeof address === 'string') throw new Error('no port assigned');
    return await use(address.port);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
}

/** The disconnect-related messages, in the order they were logged. */
function disconnectMessages(lines: readonly LogLine[]): unknown[] {
  const wanted: unknown[] = [
    CACHE_DISCONNECTED,
    DATABASE_DISCONNECTED,
    CACHE_DISCONNECT_FAILED_MESSAGE,
    DATABASE_DISCONNECT_FAILED_MESSAGE,
  ];
  return lines.map((line) => line['msg']).filter((msg) => wanted.includes(msg));
}

function jsonLines(output: string): LogLine[] {
  const lines: LogLine[] = [];
  for (const raw of output.split('\n')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isLogLine(parsed)) lines.push(parsed);
    } catch {
      // not a JSON line
    }
  }
  return lines;
}

describe('service started from http-kit pieces', () => {
  it('serves /health, then exits 0 on SIGTERM, disconnects the cache and the database and frees the port', async () => {
    const port = await freePort();
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: String(port), LOG_LEVEL: 'info' });

    const response = await waitForHealth(running, port);
    expect(response.headers.get('x-request-id')).toMatch(UUID_V4);
    running.child.kill('SIGTERM');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(await canBind(port)).toBe(true);
    const lines = jsonLines(running.output());
    expect(lines.some((line) => line['service'] === 'fixture-service')).toBe(true);
    expect(lines.some((line) => line['signal'] === 'SIGTERM')).toBe(true);
    expect(disconnectMessages(lines)).toEqual([CACHE_DISCONNECTED, DATABASE_DISCONNECTED]);
  });

  it('exits 1 on SIGTERM when the cache disconnect throws, still disconnecting the database', async () => {
    const port = await freePort();
    const running = startFixture({
      DATABASE_URL: DB_URL,
      FIXTURE_TOKEN: TOKEN,
      PORT: String(port),
      LOG_LEVEL: 'info',
      ...CACHE_FAILS,
    });

    await waitForHealth(running, port);
    running.child.kill('SIGTERM');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    const lines = jsonLines(running.output());
    expect(disconnectMessages(lines)).toEqual([
      CACHE_DISCONNECTED,
      CACHE_DISCONNECT_FAILED_MESSAGE,
      DATABASE_DISCONNECTED,
    ]);
    const failure = lines.find((line) => line['msg'] === CACHE_DISCONNECT_FAILED_MESSAGE);
    expect(failure?.['level']).toBe(LEVEL_ERROR);
    expect(JSON.stringify(failure)).toContain('fixture cache disconnect failed');
    expect(await canBind(port)).toBe(true);
  });

  it('exits 0 on SIGINT too', async () => {
    const port = await freePort();
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: String(port) });

    await waitForHealth(running, port);
    running.child.kill('SIGINT');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGINT');

    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
  });

  it('exits 1 with a structured error log and disconnects the cache and the database when the port is taken', async () => {
    const lines = await takenPort(async (port) => {
      const running = startFixture({
        DATABASE_URL: DB_URL,
        FIXTURE_TOKEN: TOKEN,
        PORT: String(port),
        LOG_LEVEL: 'info',
      });

      const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on EADDRINUSE');

      expect(exit.code).toBe(EXIT_FAILURE);
      return jsonLines(running.output());
    });

    const errors = lines.filter((line) => line['level'] === LEVEL_ERROR);
    expect(errors.map((line) => line['msg'])).toEqual([START_FAILED_MESSAGE]);
    expect(JSON.stringify(errors)).toContain('EADDRINUSE');
    expect(disconnectMessages(lines)).toEqual([CACHE_DISCONNECTED, DATABASE_DISCONNECTED]);
  });

  it('still disconnects the database when the cache throws after a failed listen, and exits 1', async () => {
    const lines = await takenPort(async (port) => {
      const running = startFixture({
        DATABASE_URL: DB_URL,
        FIXTURE_TOKEN: TOKEN,
        PORT: String(port),
        LOG_LEVEL: 'info',
        ...CACHE_FAILS,
      });

      const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on EADDRINUSE');

      expect(exit.code).toBe(EXIT_FAILURE);
      return jsonLines(running.output());
    });

    const errors = lines.filter((line) => line['level'] === LEVEL_ERROR);
    expect(errors.map((line) => line['msg'])).toEqual([START_FAILED_MESSAGE, CACHE_DISCONNECT_FAILED_MESSAGE]);
    expect(disconnectMessages(lines)).toEqual([
      CACHE_DISCONNECTED,
      CACHE_DISCONNECT_FAILED_MESSAGE,
      DATABASE_DISCONNECTED,
    ]);
  });
});

describe('loadConfigOrExit', () => {
  it('exits 1 printing the ConfigError message and never listens when DATABASE_URL is missing', async () => {
    const port = await freePort();
    const running = startFixture({ FIXTURE_TOKEN: TOKEN, PORT: String(port) });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on bad env');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain(
      `${INVALID_ENV_HEADER}\n  DATABASE_URL: Invalid input: expected string, received undefined`,
    );
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming PORT when PORT=0', async () => {
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: '0' });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on bad env');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('PORT');
  });

  it('exits 1 naming the secret variable without leaking a short value', async () => {
    const port = await freePort();
    const shortToken = 'tiny';
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: shortToken, PORT: String(port) });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on short secret');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('FIXTURE_TOKEN: must be at least 8 bytes');
    expect(running.output()).not.toContain(shortToken);
    expect(await canBind(port)).toBe(true);
  });

  it('writes the whole ConfigError message before exiting, even one larger than a pipe buffer', async () => {
    const running = processes.track(
      startServiceProcess({
        cwd: FIXTURE_DIR,
        env: { [MESSAGE_LINES_ENV]: String(CONFIG_ERROR_LINES) },
        entry: CONFIG_ERROR_ENTRY,
      }),
    );

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on config error');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toBe(`${numberedMessage(CONFIG_ERROR_LINES)}\n`);
  });

  it('listens on the configured HOST and PORT', async () => {
    const port = await freePort();
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: String(port), HOST: '127.0.0.1' });

    const response = await waitForHealth(running, port);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});
