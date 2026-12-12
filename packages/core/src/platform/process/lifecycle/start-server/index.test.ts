import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { UUID_V4, freePort, isLogLine, startServiceProcess, waitForHealth } from '../../../../testing/http/index.ts';
import type { LogLine, ServiceProcess } from '../../../../testing/http/index.ts';

const FIXTURE_DIR = fileURLToPath(new URL('../../../../testing/http/fixtures/service/', import.meta.url));
const EXIT_TIMEOUT_MS = 10_000;
const DB_URL = 'postgresql://u:p@127.0.0.1:5433/never_connected';
const TOKEN = 'fixture-token-ok';
const LEVEL_ERROR = 50;

const started: ServiceProcess[] = [];

afterEach(() => {
  for (const running of started.splice(0)) {
    if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill('SIGKILL');
  }
});

function startFixture(env: Readonly<Record<string, string>>): ServiceProcess {
  const running = startServiceProcess({ cwd: FIXTURE_DIR, env });
  started.push(running);
  return running;
}

async function canBind(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout waiting for ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  it('serves /health, then exits 0 on SIGTERM, runs disconnect and frees the port', async () => {
    const port = await freePort();
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: String(port), LOG_LEVEL: 'info' });

    const response = await waitForHealth(running, port);
    expect(response.headers.get('x-request-id')).toMatch(UUID_V4);
    running.child.kill('SIGTERM');
    const exit = await withTimeout(running.exited, EXIT_TIMEOUT_MS, 'exit after SIGTERM');

    expect(exit).toEqual({ code: 0, signal: null });
    expect(await canBind(port)).toBe(true);
    const lines = jsonLines(running.output());
    expect(lines.some((line) => line['service'] === 'fixture-service')).toBe(true);
    expect(lines.some((line) => line['signal'] === 'SIGTERM')).toBe(true);
    expect(lines.some((line) => line['msg'] === 'fixture disconnected')).toBe(true);
  });

  it('exits 0 on SIGINT too', async () => {
    const port = await freePort();
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: String(port) });

    await waitForHealth(running, port);
    running.child.kill('SIGINT');
    const exit = await withTimeout(running.exited, EXIT_TIMEOUT_MS, 'exit after SIGINT');

    expect(exit).toEqual({ code: 0, signal: null });
  });

  it('exits 1 with a structured error log and runs disconnect when the port is taken', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', resolve));
    try {
      const address = blocker.address();
      if (address === null || typeof address === 'string') throw new Error('no port assigned');
      const running = startFixture({
        DATABASE_URL: DB_URL,
        FIXTURE_TOKEN: TOKEN,
        PORT: String(address.port),
        LOG_LEVEL: 'info',
      });

      const exit = await withTimeout(running.exited, EXIT_TIMEOUT_MS, 'exit on EADDRINUSE');

      expect(exit.code).toBe(1);
      const lines = jsonLines(running.output());
      const errors = lines.filter((line) => line['level'] === LEVEL_ERROR);
      expect(errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(errors)).toContain('EADDRINUSE');
      expect(lines.some((line) => line['msg'] === 'fixture disconnected')).toBe(true);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});

describe('loadConfigOrExit', () => {
  it('exits 1 printing the ConfigError message and never listens when DATABASE_URL is missing', async () => {
    const port = await freePort();
    const running = startFixture({ FIXTURE_TOKEN: TOKEN, PORT: String(port) });

    const exit = await withTimeout(running.exited, EXIT_TIMEOUT_MS, 'exit on bad env');

    expect(exit.code).toBe(1);
    expect(running.output()).toContain(
      'Invalid environment variables:\n  DATABASE_URL: Invalid input: expected string, received undefined',
    );
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming PORT when PORT=0', async () => {
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: '0' });

    const exit = await withTimeout(running.exited, EXIT_TIMEOUT_MS, 'exit on bad env');

    expect(exit.code).toBe(1);
    expect(running.output()).toContain('PORT');
  });

  it('exits 1 naming the secret variable without leaking a short value', async () => {
    const port = await freePort();
    const shortToken = 'tiny';
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: shortToken, PORT: String(port) });

    const exit = await withTimeout(running.exited, EXIT_TIMEOUT_MS, 'exit on short secret');

    expect(exit.code).toBe(1);
    expect(running.output()).toContain('FIXTURE_TOKEN: must be at least 8 bytes');
    expect(running.output()).not.toContain(shortToken);
    expect(await canBind(port)).toBe(true);
  });

  it('listens on the configured HOST and PORT', async () => {
    const port = await freePort();
    const running = startFixture({ DATABASE_URL: DB_URL, FIXTURE_TOKEN: TOKEN, PORT: String(port), HOST: '127.0.0.1' });

    const response = await waitForHealth(running, port);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});
