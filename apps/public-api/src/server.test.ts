import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { RedisClient } from '@orders/core';
import {
  canBind,
  createTracker,
  killIfRunning,
  openTestRedis,
  pollFor,
  testRedisUrl,
  withTimeout,
  testDatabaseUrl,
  truncateAll,
  TEST_PROCESS_WAIT_MS,
  TEST_WAIT_MS,
  UUID_V4,
  freePort,
  parseLogLines,
  startServiceProcess,
  waitForHealth,
  LEVEL_ERROR,
  LEVEL_WARN,
} from '@orders/core/testing';
import { SLOW_QUERY_MESSAGE, SLOW_REDIS_COMMAND_MESSAGE, createPrismaClient, productListKey } from '@orders/core';
import { EXIT_FAILURE, EXIT_SUCCESS } from '@orders/core/process';
import type { ServiceProcess } from '@orders/core/testing';
import { TEST_JWT_SECRET } from './testing/build-test-app/index.ts';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

const processes = createTracker(killIfRunning);

afterEach(() => {
  processes.releaseAll();
});

function startServer(env: Readonly<Record<string, string>>): ServiceProcess {
  const running = startServiceProcess({ cwd: PACKAGE_DIR, env: { REDIS_URL: testRedisUrl, ...env } });
  return processes.track(running);
}

interface CachedAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly stored: unknown;
}

// A request served before the Redis client is 'ready' is not cached, so repeat until the key appears.
async function fetchUntilCached(redis: RedisClient, url: string, key: string): Promise<CachedAnswer> {
  return pollFor(
    async () => {
      const response = await fetch(url);
      const body: unknown = await response.json();
      const value = await redis.get(key);
      return value === null ? undefined : { status: response.status, body, stored: JSON.parse(value) };
    },
    { timeoutMs: TEST_WAIT_MS, what: `key ${key}`, timeoutError: () => new Error(`key ${key} was not stored`) },
  );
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
    processes.track(running);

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
      const keysBefore = await redis.keys('*');

      const answer = await fetchUntilCached(redis, `http://127.0.0.1:${port}/products`, productListKey());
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

describe('server process slow-operation lines', () => {
  it('with SLOW_QUERY_MS=0 and SLOW_REDIS_MS=0 logs every statement and Redis command of a request at warn, under its id', async () => {
    // Arrange: a zero threshold makes every operation that took any time slow
    await truncateAll();
    const port = await freePort();
    const running = startServer({
      DATABASE_URL: testDatabaseUrl,
      JWT_SECRET: TEST_JWT_SECRET,
      PORT: String(port),
      SLOW_QUERY_MS: '0',
      SLOW_REDIS_MS: '0',
    });
    await waitForHealth(running, port);
    const requestId = 'req-slow-wired';

    // Act: until Redis is ready a request skips the cache, so repeat until both kinds of line are there
    const lines = await pollFor(
      async () => {
        await fetch(`http://127.0.0.1:${port}/products`, { headers: { 'x-request-id': requestId } });
        const ofRequest = parseLogLines(running.output()).filter((line) => line['requestId'] === requestId);
        const messages = new Set(ofRequest.map((line) => line['msg']));
        return messages.has(SLOW_QUERY_MESSAGE) && messages.has(SLOW_REDIS_COMMAND_MESSAGE) ? ofRequest : undefined;
      },
      { timeoutMs: TEST_WAIT_MS, what: 'slow query and slow redis command lines' },
    );
    running.child.kill('SIGTERM');
    await withTimeout(running.exited, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');

    // Assert
    expect(lines.find((line) => line['msg'] === SLOW_QUERY_MESSAGE)).toMatchObject({
      level: LEVEL_WARN,
      service: 'public-api',
      durationMs: expect.any(Number),
      query: expect.stringContaining('"products"'),
    });
    expect(lines.find((line) => line['msg'] === SLOW_REDIS_COMMAND_MESSAGE)).toMatchObject({
      level: LEVEL_WARN,
      service: 'public-api',
      command: expect.any(String),
      durationMs: expect.any(Number),
    });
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
