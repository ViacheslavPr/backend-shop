import { API_KEY_HEADER } from '@orders/contracts';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { testRedisUrl } from '@orders/core/testing';
import { testDatabaseUrl } from '@orders/core/testing';
import { TEST_PROCESS_WAIT_MS, UUID_V4, freePort, parseLogLines, startServiceProcess, waitForHealth } from '@orders/core/testing';
import { EXIT_FAILURE, EXIT_SUCCESS } from '@orders/core/process';
import type { LogLine, ServiceProcess } from '@orders/core/testing';
import { TEST_API_KEY } from './testing/api-key/index.ts';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

const started: ServiceProcess[] = [];

afterEach(() => {
  for (const running of started.splice(0)) {
    if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill('SIGKILL');
  }
});

function startServer(env: Readonly<Record<string, string>>): ServiceProcess {
  const running = startServiceProcess({ cwd: PACKAGE_DIR, env });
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

function without(env: Readonly<Record<string, string>>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== key));
}

const validEnv = (port: number): Record<string, string> => ({
  DATABASE_URL: testDatabaseUrl,
  REDIS_URL: testRedisUrl,
  PRIVATE_API_KEY: TEST_API_KEY,
  PORT: String(port),
  LOG_LEVEL: 'info',
});

describe('server process', () => {
  it('serves /health, then exits 0 on SIGTERM and frees the port', async () => {
    const port = await freePort();
    const running = startServer(validEnv(port));

    const response = await waitForHealth(running, port);
    expect(response.headers.get('x-request-id')).toMatch(UUID_V4);
    running.child.kill('SIGTERM');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(await canBind(port)).toBe(true);
    const lines = parseLogLines(running.output());
    expect(lines.some((line) => line['service'] === 'private-api')).toBe(true);
    expect(lines.some((line) => line['signal'] === 'SIGTERM')).toBe(true);
  });

  it('listens on 3001 by default when PORT is not set', async () => {
    const running = startServer(without(validEnv(0), 'PORT'));

    const response = await waitForHealth(running, 3001);
    running.child.kill('SIGTERM');
    await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(response.status).toBe(200);
  });

  it('never prints the key in the process output', async () => {
    const port = await freePort();
    const running = startServer(validEnv(port));
    await waitForHealth(running, port);

    const answer = await fetch(`http://127.0.0.1:${port}/no/such/route`, { headers: { [API_KEY_HEADER]: TEST_API_KEY } });
    running.child.kill('SIGTERM');
    await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(answer.status).toBe(404);
    expect(running.output()).not.toContain(TEST_API_KEY);
  });

  it('exits 1 naming PRIVATE_API_KEY when it is missing, and never listens', async () => {
    const port = await freePort();
    const running = startServer(without(validEnv(port), 'PRIVATE_API_KEY'));

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on missing key');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('PRIVATE_API_KEY');
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming PRIVATE_API_KEY for a 31-character key, without leaking it', async () => {
    const port = await freePort();
    const shortKey = 'short-key-0123456789-abcdefghij';
    const running = startServer({ ...validEnv(port), PRIVATE_API_KEY: shortKey });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on short key');

    expect(shortKey).toHaveLength(31);
    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('PRIVATE_API_KEY');
    expect(running.output()).not.toContain(shortKey);
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming REDIS_URL when it is missing', async () => {
    const port = await freePort();
    const running = startServer(without(validEnv(port), 'REDIS_URL'));

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on missing REDIS_URL');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('REDIS_URL');
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming DATABASE_URL when it is missing', async () => {
    const port = await freePort();
    const running = startServer(without(validEnv(port), 'DATABASE_URL'));

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on missing DATABASE_URL');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('DATABASE_URL');
  });
});

describe('server process with an unreachable Redis', () => {
  it('starts, serves /health and /ready (ready, cache down) and exits 0 on SIGTERM', async () => {
    const port = await freePort();
    const closedRedisPort = await freePort();
    const running = startServer({ ...validEnv(port), REDIS_URL: `redis://127.0.0.1:${closedRedisPort}/0` });

    const health = await waitForHealth(running, port);
    const ready = await fetch(`http://127.0.0.1:${port}/ready`);
    const readyBody: unknown = await ready.json();
    running.child.kill('SIGTERM');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(health.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(readyBody).toEqual({ status: 'ready', checks: { database: 'up', cache: 'down' } });
    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(await canBind(port)).toBe(true);
  });
});
