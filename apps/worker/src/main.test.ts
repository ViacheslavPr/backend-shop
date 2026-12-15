import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  changeOrderStatus,
  createOrder,
  createProduct,
  registerUser,
  updateProductPrice,
  productKey,
  productListKey,
  SLOW_QUERY_MESSAGE,
  SLOW_REDIS_COMMAND_MESSAGE,
} from '@orders/core';
import {
  ANNA,
  FORCED_EXIT_MESSAGE,
  SHUTTING_DOWN_MESSAGE,
  hasExited,
  waitForRedisReady,
  waitUntil,
  testPrisma,
  testServiceDeps,
  truncateAll,
  TEST_PROCESS_WAIT_MS,
  freePort,
  LEVEL_WARN,
} from '@orders/core/testing';
import { EXIT_FAILURE, EXIT_SUCCESS } from '@orders/core/process';
import type { LogLine, ServiceExit, ServiceProcess } from '@orders/core/testing';
import { buildTestWorker } from './testing/build-test-worker/index.ts';
import { holdOutboxLock, waitForBlockedOutboxQuery } from './testing/outbox-lock/index.ts';
import type { OutboxLock } from './testing/types.ts';
import { insertRawEvent, readOutbox } from './testing/outbox-rows/index.ts';
import { flushRedis } from './testing/redis/index.ts';
import {
  exitWithin,
  killStartedWorkers,
  linesWithMessage,
  outputLines,
  stateAfter,
  startWorker,
  startWorkerWithoutDatabaseUrl,
  waitForLines,
  waitForReady,
} from './testing/worker-process/index.ts';
import { BATCH_FAILED_MESSAGE } from './outbox/processing/worker-loop/index.ts';
import { SERVICE_NAME, STARTED_MESSAGE } from './shared/service/index.ts';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
  DEFAULT_OUTBOX_RETENTION_HOURS,
} from './config/index.ts';

const businessDeps = testServiceDeps;
const helper = buildTestWorker();
const SECRET_PASSWORD = 'pw-must-not-leak-77c1';
const GRACE_MS = 400;

let lock: OutboxLock | undefined;

beforeAll(async () => {
  await waitForRedisReady(helper.redis);
});

afterAll(async () => {
  await helper.close();
});

beforeEach(async () => {
  await truncateAll();
  await flushRedis(helper.redis);
});

afterEach(async () => {
  killStartedWorkers();
  await lock?.release();
  lock = undefined;
});

async function unprocessedCount(): Promise<number> {
  return testPrisma.outboxEvent.count({ where: { processedAt: null } });
}

async function insertCreated(orderId: number): Promise<string> {
  const row = await insertRawEvent({
    type: 'order.created',
    payload: { orderId, userId: 1, totalMinor: 100, items: [] },
  });
  return row.id;
}

/** Waits until the worker's claim query is blocked behind `held`; fails at once if the worker exits first. */
async function waitForBlockedClaim(held: OutboxLock, running: ServiceProcess): Promise<void> {
  await waitForBlockedOutboxQuery(held, running.exited);
}

async function closedPortUrl(scheme: string, credentials: string, path: string): Promise<string> {
  return `${scheme}://${credentials}127.0.0.1:${await freePort()}${path}`;
}

async function sigterm(running: ServiceProcess): Promise<ServiceExit> {
  running.child.kill('SIGTERM');
  return exitWithin(running, TEST_PROCESS_WAIT_MS, 'exit after SIGTERM');
}

describe('worker process end to end', () => {
  it('processes real business events, logs notifications without PII, invalidates caches and exits 0 on SIGTERM', async () => {
    // Arrange
    const running = startWorker();
    await waitForReady(running);
    const user = await registerUser(businessDeps, {
      email: 'buyer@example.com',
      name: 'Buyer',
      password: ANNA.password,
    });
    const { product } = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    await helper.redis.set(productKey(product.id), 'stale-product');
    await helper.redis.set(productListKey(), 'stale-list');
    await helper.redis.set(productKey(product.id + 1), 'other-product');

    // Act
    const { order } = await createOrder(businessDeps, {
      userId: user.id,
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      items: [{ productId: product.id, quantity: 2 }],
    });
    await changeOrderStatus(businessDeps, { orderId: order.id, toStatus: 'CONFIRMED' });
    await updateProductPrice(businessDeps, { productId: product.id, priceMinor: 1200 });
    await waitUntil(async () => (await readOutbox()).length === 4 && (await unprocessedCount()) === 0, {
      timeoutMs: TEST_PROCESS_WAIT_MS,
      what: 'all four outbox events processed',
    });
    const exit = await sigterm(running);

    // Assert
    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    const notifications = outputLines(running).filter((line) => 'notification' in line);
    expect(
      notifications.map((line) => [line['notification'], line['orderId'], line['fromStatus'], line['toStatus']]),
    ).toEqual([
      ['order.created', order.id, undefined, undefined],
      ['order.status_changed', order.id, 'CREATED', 'CONFIRMED'],
    ]);
    expect(await helper.redis.get(productKey(product.id))).toBeNull();
    expect(await helper.redis.get(productListKey())).toBeNull();
    expect(await helper.redis.get(productKey(product.id + 1))).toBe('other-product');
    expect(running.output()).not.toContain('buyer@example.com');
    const [shuttingDown] = linesWithMessage(running, SHUTTING_DOWN_MESSAGE);
    expect(shuttingDown).toMatchObject({ signal: 'SIGTERM', service: SERVICE_NAME });
    expect(linesWithMessage(running, STARTED_MESSAGE)).toEqual([
      expect.objectContaining({
        service: SERVICE_NAME,
        pollIntervalMs: 100,
        batchSize: DEFAULT_BATCH_SIZE,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
        outboxRetentionHours: DEFAULT_OUTBOX_RETENTION_HOURS,
        outboxCleanupIntervalMs: DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
      }),
    ]);
  });
});

describe('worker process slow-operation lines', () => {
  it('with SLOW_QUERY_MS=0 and SLOW_REDIS_MS=0 logs the statements and Redis commands of an event under its eventId and requestId', async () => {
    // Arrange: a zero threshold makes every operation that took any time slow
    const requestId = 'req-worker-slow';
    const { id: eventId } = await insertRawEvent({
      type: 'product.price_changed',
      payload: { productId: 1, oldPriceMinor: 100, newPriceMinor: 200 },
      requestId,
    });
    const running = startWorker({ SLOW_QUERY_MS: '0', SLOW_REDIS_MS: '0' });
    const ofEvent = (): LogLine[] => outputLines(running).filter((line) => line['eventId'] === eventId);

    // Act
    await waitForLines(
      running,
      () => {
        const messages = new Set(ofEvent().map((line) => line['msg']));
        return messages.has(SLOW_QUERY_MESSAGE) && messages.has(SLOW_REDIS_COMMAND_MESSAGE);
      },
      'slow query and slow redis command lines of the event',
    );
    await sigterm(running);

    // Assert: inside the batch transaction too, every line of the event carries the request that wrote it
    expect(ofEvent().every((line) => line['requestId'] === requestId)).toBe(true);
    expect(ofEvent().find((line) => line['msg'] === SLOW_QUERY_MESSAGE)).toMatchObject({
      level: LEVEL_WARN,
      service: SERVICE_NAME,
      durationMs: expect.any(Number),
      query: expect.any(String),
    });
    expect(ofEvent().find((line) => line['msg'] === SLOW_REDIS_COMMAND_MESSAGE)).toMatchObject({
      level: LEVEL_WARN,
      service: SERVICE_NAME,
      command: expect.any(String),
      durationMs: expect.any(Number),
    });
  });
});

describe('worker process signals', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('exits 0 on %s and logs the signal', async (signal) => {
    // Arrange
    const running = startWorker();
    await waitForReady(running);

    // Act
    running.child.kill(signal);
    const exit = await exitWithin(running, TEST_PROCESS_WAIT_MS, `exit after ${signal}`);

    // Assert
    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(linesWithMessage(running, SHUTTING_DOWN_MESSAGE)).toEqual([
      expect.objectContaining({ signal, service: SERVICE_NAME }),
    ]);
  });
});

describe('worker process configuration errors', () => {
  it('exits 1 naming DATABASE_URL, without starting, when it is missing', async () => {
    // Arrange
    const running = startWorkerWithoutDatabaseUrl();

    // Act
    const exit = await exitWithin(running, TEST_PROCESS_WAIT_MS, 'exit on missing DATABASE_URL');

    // Assert
    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    expect(running.output()).toContain('DATABASE_URL');
    expect(linesWithMessage(running, STARTED_MESSAGE)).toEqual([]);
  });

  it.each(['0', '101', 'many'])('exits 1 naming BATCH_SIZE for the invalid value %s', async (value) => {
    // Arrange
    const running = startWorker({ BATCH_SIZE: value });

    // Act
    const exit = await exitWithin(running, TEST_PROCESS_WAIT_MS, 'exit on invalid BATCH_SIZE');

    // Assert
    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    expect(running.output()).toContain('BATCH_SIZE');
    expect(linesWithMessage(running, STARTED_MESSAGE)).toEqual([]);
  });

  it.each(['1', '100'])('starts with the boundary BATCH_SIZE %s', async (value) => {
    // Arrange
    const running = startWorker({ BATCH_SIZE: value });

    // Act
    await waitForReady(running);

    // Assert
    expect(linesWithMessage(running, STARTED_MESSAGE)).toEqual([expect.objectContaining({ batchSize: Number(value) })]);
    expect(await sigterm(running)).toEqual({ code: EXIT_SUCCESS, signal: null });
  });

  it('never prints configuration values', async () => {
    // Arrange
    const databaseUrl = `postgresql://orders:${SECRET_PASSWORD}@127.0.0.1:5433/orders`;
    const running = startWorker({ DATABASE_URL: databaseUrl, BATCH_SIZE: 'leaky-batch-value' });

    // Act
    const exit = await exitWithin(running, TEST_PROCESS_WAIT_MS, 'exit on invalid BATCH_SIZE');

    // Assert
    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    expect(running.output()).not.toContain(SECRET_PASSWORD);
    expect(running.output()).not.toContain('leaky-batch-value');
  });
});

describe('worker process with unavailable dependencies', () => {
  it('keeps running when Postgres is down at startup, logs failed batches without the password, exits 0 on SIGTERM', async () => {
    // Arrange
    const databaseUrl = await closedPortUrl('postgresql', `orders:${SECRET_PASSWORD}@`, '/orders');
    const running = startWorker({ DATABASE_URL: databaseUrl });

    // Act
    await waitForReady(running);
    await waitForLines(
      running,
      (lines) => lines.filter((line) => line['msg'] === BATCH_FAILED_MESSAGE).length >= 2,
      'two failed batches',
    );
    const stillRunning = !hasExited(running);
    const exit = await sigterm(running);

    // Assert
    expect(stillRunning).toBe(true);
    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(running.output()).not.toContain(SECRET_PASSWORD);
  });

  it('with Redis down still handles order.created, and counts one failed attempt for product.price_changed, then pauses its retry', async () => {
    // Arrange
    const redisUrl = await closedPortUrl('redis', '', '/0');
    const created = await insertCreated(1);
    const priced = await insertRawEvent({
      type: 'product.price_changed',
      payload: { productId: 1, oldPriceMinor: 100, newPriceMinor: 200 },
    });
    const running = startWorker({ REDIS_URL: redisUrl });

    // Act
    await waitForReady(running);
    await waitUntil(
      async () => {
        const rows = await readOutbox();
        const pricedRow = rows.find((row) => row.id === priced.id);
        const createdRow = rows.find((row) => row.id === created);
        return createdRow?.processedAt != null && (pricedRow?.attempts ?? 0) >= 1;
      },
      { timeoutMs: TEST_PROCESS_WAIT_MS, what: 'created processed and price_changed attempted' },
    );
    // Several 100 ms polls pass, all inside the first 2 s retry pause.
    const afterPolls = await stateAfter(running, GRACE_MS);
    const exit = await sigterm(running);

    // Assert
    expect(afterPolls).toBe('running');
    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    const rows = await readOutbox();
    const pricedRow = rows.find((row) => row.id === priced.id);
    expect(pricedRow?.attempts).toBe(1);
    expect(pricedRow?.processedAt).toBeNull();
    expect(pricedRow?.lastError).toEqual(expect.any(String));
    expect(rows.find((row) => row.id === created)?.processedAt).toEqual(expect.any(Date));
  });
});

describe('worker process shutdown with an in-flight batch', () => {
  it('does not exit while the batch is blocked, then finishes it and exits 0 once unblocked', async () => {
    // Arrange
    const id = await insertCreated(1);
    const held = await holdOutboxLock();
    lock = held;
    const running = startWorker();
    await waitForReady(running);
    await waitForBlockedClaim(held, running);

    // Act
    running.child.kill('SIGTERM');
    await waitForLines(
      running,
      (lines) => lines.some((line) => line['msg'] === SHUTTING_DOWN_MESSAGE),
      SHUTTING_DOWN_MESSAGE,
    );
    const whileLocked = await stateAfter(running, GRACE_MS);
    await lock.release();
    lock = undefined;
    const exit = await exitWithin(running, TEST_PROCESS_WAIT_MS, 'exit after the lock is released');

    // Assert
    expect(whileLocked).toBe('running');
    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    const row = (await readOutbox()).find((candidate) => candidate.id === id);
    expect(row?.processedAt).toEqual(expect.any(Date));
    expect(row?.attempts).toBe(0);
  });

  it('exits 1 on shutdown timeout and the unfinished batch rolls back', async () => {
    // Arrange
    const id = await insertCreated(1);
    const held = await holdOutboxLock();
    lock = held;
    const running = startWorker({ SHUTDOWN_TIMEOUT_MS: '300' });
    await waitForReady(running);
    await waitForBlockedClaim(held, running);

    // Act
    const exit = await sigterm(running);
    await lock.release();
    lock = undefined;

    // Assert
    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    expect(linesWithMessage(running, FORCED_EXIT_MESSAGE)).toEqual([
      expect.objectContaining({ reason: 'shutdown timeout' }),
    ]);
    const [row] = await readOutbox();
    expect(row).toMatchObject({ id, processedAt: null, attempts: 0, lastError: null });
  });

  it('exits 1 immediately on a second SIGTERM while the batch is blocked', async () => {
    // Arrange
    const id = await insertCreated(1);
    const held = await holdOutboxLock();
    lock = held;
    const running = startWorker();
    await waitForReady(running);
    await waitForBlockedClaim(held, running);
    running.child.kill('SIGTERM');
    await waitForLines(
      running,
      (lines) => lines.some((line) => line['msg'] === SHUTTING_DOWN_MESSAGE),
      SHUTTING_DOWN_MESSAGE,
    );

    // Act
    running.child.kill('SIGTERM');
    const exit = await exitWithin(running, TEST_PROCESS_WAIT_MS, 'exit after the second SIGTERM');
    await lock.release();
    lock = undefined;

    // Assert
    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    expect(linesWithMessage(running, FORCED_EXIT_MESSAGE)).toEqual([
      expect.objectContaining({ reason: 'second SIGTERM' }),
    ]);
    const [row] = await readOutbox();
    expect(row).toMatchObject({ id, processedAt: null, attempts: 0 });
  });
});
