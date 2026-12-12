import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { testRedisUrl } from '@orders/core/testing';
import { testDatabaseUrl, truncateAll } from '@orders/core/testing';
import { createPrismaClient } from '@orders/core';
import { TEST_POLL_MS, TEST_PROCESS_WAIT_MS, TEST_WAIT_MS, UUID_V4, freePort, parseLogLines, startServiceProcess, waitForHealth } from '@orders/core/testing';
import { EXIT_FAILURE, EXIT_SUCCESS } from '@orders/core/process';
import type { LogLine, ServiceProcess } from '@orders/core/testing';
import { TEST_JWT_SECRET } from './testing/build-test-app/index.ts';
import { openTestRedis } from './testing/test-redis/index.ts';
import { LEVEL_ERROR } from '@orders/core/testing';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

const started: ServiceProcess[] = [];

afterEach(() => {
  for (const running of started.splice(0)) {
    if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill('SIGKILL');
  }
});

function startServer(env: Readonly<Record<string, string>>): ServiceProcess {
  const running = startServiceProcess({ cwd: PACKAGE_DIR, env: { REDIS_URL: testRedisUrl, ...env } });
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

interface CachedAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly stored: unknown;
}

// A request served before the Redis client is 'ready' is not cached, so repeat until the key appears.
async function fetchUntilCached(redis: Awaited<ReturnType<typeof openTestRedis>>, url: string, key: string): Promise<CachedAnswer> {
  const deadline = Date.now() + TEST_WAIT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(url);
    const body: unknown = await response.json();
    const value = await redis.get(key);
    if (value !== null) {
      const stored: unknown = JSON.parse(value);
      return { status: response.status, body, stored };
    }
    await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
  }
  throw new Error(`key ${key} was not stored`);
}

describe('server process', () => {
  it('serves /health, then exits 0 on SIGTERM and frees the port', async () => {
    const port = await freePort();
    const running = startServer({
      DATABASE_URL: testDatabaseUrl,
      JWT_SECRET: TEST_JWT_SECRET,
      PORT: String(port),
      LOG_LEVEL: 'info',
    });

    const response = await waitForHealth(running, port);
    expect(response.headers.get('x-request-id')).toMatch(UUID_V4);
    running.child.kill('SIGTERM');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(await canBind(port)).toBe(true);
    const lines = parseLogLines(running.output());
    expect(lines.some((line) => line['service'] === 'public-api')).toBe(true);
    expect(lines.some((line) => line['signal'] === 'SIGTERM')).toBe(true);
  });

  it('exits 1 with a structured error log when the port is taken', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', resolve));
    try {
      const address = blocker.address();
      if (address === null || typeof address === 'string') throw new Error('no port assigned');
      const running = startServer({
        DATABASE_URL: testDatabaseUrl,
        JWT_SECRET: TEST_JWT_SECRET,
        PORT: String(address.port),
        LOG_LEVEL: 'info',
      });

      const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on EADDRINUSE');

      expect(exit.code).toBe(EXIT_FAILURE);
      const errors = parseLogLines(running.output()).filter((line) => line['level'] === LEVEL_ERROR);
      expect(errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(errors)).toContain('EADDRINUSE');
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('exits 0 on SIGINT too', async () => {
    const port = await freePort();
    const running = startServer({ DATABASE_URL: testDatabaseUrl, JWT_SECRET: TEST_JWT_SECRET, PORT: String(port) });

    await waitForHealth(running, port);
    running.child.kill('SIGINT');
    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGINT');

    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
  });

  it('exits 1 naming DATABASE_URL when it is missing', async () => {
    const port = await freePort();
    const running = startServer({ JWT_SECRET: TEST_JWT_SECRET, PORT: String(port) });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on bad env');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('DATABASE_URL');
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming PORT when PORT=0', async () => {
    const running = startServer({ DATABASE_URL: testDatabaseUrl, JWT_SECRET: TEST_JWT_SECRET, PORT: '0' });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on bad env');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('PORT');
  });

  it('exits 1 naming JWT_SECRET, without leaking a short value, and never listens', async () => {
    const port = await freePort();
    const shortSecret = 'short-secret-value';
    const running = startServer({ DATABASE_URL: testDatabaseUrl, JWT_SECRET: shortSecret, PORT: String(port) });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on short JWT_SECRET');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('JWT_SECRET');
    expect(running.output()).not.toContain(shortSecret);
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming JWT_SECRET when it is missing', async () => {
    const port = await freePort();
    const running = startServer({ DATABASE_URL: testDatabaseUrl, PORT: String(port) });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on missing JWT_SECRET');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('JWT_SECRET');
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming REDIS_URL when it is missing, and never listens', async () => {
    const port = await freePort();
    const running = startServiceProcess({
      cwd: PACKAGE_DIR,
      env: { DATABASE_URL: testDatabaseUrl, JWT_SECRET: TEST_JWT_SECRET, PORT: String(port) },
    });
    started.push(running);

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on missing REDIS_URL');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('REDIS_URL');
    expect(await canBind(port)).toBe(true);
  });

  it('exits 1 naming REDIS_URL when it is not a redis URL', async () => {
    const port = await freePort();
    const running = startServer({
      DATABASE_URL: testDatabaseUrl,
      JWT_SECRET: TEST_JWT_SECRET,
      PORT: String(port),
      REDIS_URL: 'http://x',
    });

    const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit on bad REDIS_URL');

    expect(exit.code).toBe(EXIT_FAILURE);
    expect(running.output()).toContain('REDIS_URL');
  });
});

describe('server process with a live Redis', () => {
  it('caches the catalog list in the Redis from REDIS_URL', async () => {
    const redis = await openTestRedis();
    const prisma = createPrismaClient(testDatabaseUrl);
    try {
      await truncateAll();
      await redis.flushdb();
      const row = await prisma.product.create({ data: { name: 'Ticket Perm - Omsk', priceMinor: 777 } });
      const port = await freePort();
      const running = startServer({
        DATABASE_URL: testDatabaseUrl,
        JWT_SECRET: TEST_JWT_SECRET,
        PORT: String(port),
        REDIS_URL: testRedisUrl,
      });
      await waitForHealth(running, port);
      const keysBefore = await redis.keys('orders:v1:products:*');

      const answer = await fetchUntilCached(redis, `http://127.0.0.1:${port}/products`, 'orders:v1:products:list');
      running.child.kill('SIGTERM');
      const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

      expect(keysBefore).toEqual([]);
      expect(answer.status).toBe(200);
      expect(answer.stored).toEqual(answer.body);
      expect(answer.stored).toEqual([
        {
          id: row.id,
          name: 'Ticket Perm - Omsk',
          priceMinor: 777,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      ]);
      expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    } finally {
      await prisma.$disconnect();
      await redis.flushdb();
      redis.disconnect();
    }
  });
});

describe('server process with an unreachable Redis', () => {
  it('starts, serves /health, /ready (ready, cache down) and the catalog from the database, and exits 0 on SIGTERM', async () => {
    const prisma = createPrismaClient(testDatabaseUrl);
    try {
      await truncateAll();
      const row = await prisma.product.create({ data: { name: 'Ticket Moscow - Kazan', priceMinor: 150000 } });
      const port = await freePort();
      const closedRedisPort = await freePort();
      const running = startServer({
        DATABASE_URL: testDatabaseUrl,
        JWT_SECRET: TEST_JWT_SECRET,
        PORT: String(port),
        REDIS_URL: `redis://127.0.0.1:${closedRedisPort}/0`,
        LOG_LEVEL: 'info',
      });

      const health = await waitForHealth(running, port);
      const ready = await fetch(`http://127.0.0.1:${port}/ready`);
      const readyBody: unknown = await ready.json();
      const list = await fetch(`http://127.0.0.1:${port}/products`);
      const one = await fetch(`http://127.0.0.1:${port}/products/${row.id}`);
      running.child.kill('SIGTERM');
      const exit = await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

      expect(health.status).toBe(200);
      expect(ready.status).toBe(200);
      expect(readyBody).toEqual({ status: 'ready', checks: { database: 'up', cache: 'down' } });
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual([
        {
          id: row.id,
          name: 'Ticket Moscow - Kazan',
          priceMinor: 150000,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      ]);
      expect(one.status).toBe(200);
      expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
      expect(await canBind(port)).toBe(true);
    } finally {
      await prisma.$disconnect();
    }
  });
});
