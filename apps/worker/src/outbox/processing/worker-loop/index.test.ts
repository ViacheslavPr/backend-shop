import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, truncateAll } from '@orders/core/testing';
import { LEVEL_ERROR, LEVEL_INFO, TEST_WAIT_MS, freePort } from '@orders/core/testing';
import { createWorkerLoop } from './index.ts';
import type { WorkerLoop } from '../../../types.ts';
import { buildTestWorker } from '../../../testing/build-test-worker/index.ts';
import type { TestWorker } from '../../../testing/build-test-worker/index.ts';
import { blockedOutboxQueries, holdOutboxLock } from '../../../testing/outbox-lock/index.ts';
import type { OutboxLock } from '../../../testing/outbox-lock/index.ts';
import { countOutbox, insertProcessedEvents, insertRawEvent, readOutbox } from '../../../testing/outbox-rows/index.ts';
import { CLEANUP_BATCH_SIZE } from '../../store/delete-processed/index.ts';
import { waitUntil } from '../../../testing/wait-until/index.ts';
import { EXPIRED_AGE_SECONDS, TEST_RETENTION_HOURS } from '../../../testing/retention/index.ts';

const POLL_INTERVAL_MS = 50;
const CLEANUP_INTERVAL_MS = 250;
const SECRET_PASSWORD = 'pw-must-not-leak-9f3a';

const cleanups: Array<() => Promise<void>> = [];

function track(worker: TestWorker, loop: WorkerLoop): void {
  cleanups.push(async () => {
    await loop.stop();
    await worker.close();
  });
}

function startLoop(worker: TestWorker): WorkerLoop {
  const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
  track(worker, loop);
  loop.start();
  return loop;
}

function startCleanupLoop(worker: TestWorker): WorkerLoop {
  const loop = createWorkerLoop(worker.deps, {
    ...worker.settings,
    pollIntervalMs: POLL_INTERVAL_MS,
    outboxRetentionHours: TEST_RETENTION_HOURS,
    outboxCleanupIntervalMs: CLEANUP_INTERVAL_MS,
  });
  track(worker, loop);
  loop.start();
  return loop;
}

function cleanupLines(worker: TestWorker, msg: string): Record<string, unknown>[] {
  return worker.logLines().filter((line) => line['msg'] === msg);
}

function createdPayload(orderId: number): { orderId: number; userId: number; totalMinor: number; items: [] } {
  return { orderId, userId: 1, totalMinor: 100, items: [] };
}

async function insertCreated(orderId: number): Promise<string> {
  const row = await insertRawEvent({ type: 'order.created', payload: createdPayload(orderId) });
  return row.id;
}

async function isProcessed(id: string): Promise<boolean> {
  const row = await testPrisma.outboxEvent.findUnique({ where: { id } });
  return row !== null && row.processedAt !== null;
}

async function pause(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

let lock: OutboxLock | undefined;

beforeEach(async () => {
  await truncateAll();
});

afterEach(async () => {
  await lock?.release();
  lock = undefined;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('worker loop polling', () => {
  it('processes an event inserted after start, then keeps polling and processes a later one', async () => {
    // Arrange
    const worker = buildTestWorker();
    startLoop(worker);

    // Act
    const first = await insertCreated(1);
    await waitUntil(() => isProcessed(first), { timeoutMs: TEST_WAIT_MS, what: 'first event processed' });
    const second = await insertCreated(2);
    await waitUntil(() => isProcessed(second), { timeoutMs: TEST_WAIT_MS, what: 'second event processed' });

    // Assert
    expect((await readOutbox()).map((row) => [row.id, row.processedAt !== null, row.attempts])).toEqual([
      [first, true, 0],
      [second, true, 0],
    ]);
  });

  it('does nothing before start()', async () => {
    // Arrange
    const worker = buildTestWorker();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
    track(worker, loop);
    const id = await insertCreated(1);

    // Act
    await pause(POLL_INTERVAL_MS * 3);

    // Assert
    expect(await isProcessed(id)).toBe(false);
  });
});

describe('worker loop start()', () => {
  it('a second start() does not open a second chain: exactly one claim query is in flight', async () => {
    // Arrange: a held table lock keeps each chain's first claim blocked, so blocked queries count the chains.
    lock = await holdOutboxLock();
    const worker = buildTestWorker();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
    track(worker, loop);

    // Act
    loop.start();
    loop.start();
    await waitUntil(async () => (await blockedOutboxQueries()) >= 1, { timeoutMs: TEST_WAIT_MS, what: 'worker blocked on claim' });
    await pause(POLL_INTERVAL_MS * 3);

    // Assert
    expect(await blockedOutboxQueries()).toBe(1);
  });

  it('start() after stop() is a no-op: a later event is never processed', async () => {
    // Arrange
    const worker = buildTestWorker();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
    track(worker, loop);
    loop.start();
    await loop.stop();
    const id = await insertCreated(1);

    // Act
    loop.start();
    await pause(POLL_INTERVAL_MS * 4);

    // Assert
    expect(await isProcessed(id)).toBe(false);
  });
});

describe('worker loop resilience', () => {
  it('logs "outbox batch failed" on every tick while Postgres is unreachable, never throws, and stops cleanly', async () => {
    // Arrange
    const closedPort = await freePort();
    const databaseUrl = `postgresql://orders:${SECRET_PASSWORD}@127.0.0.1:${closedPort}/orders`;
    const worker = buildTestWorker({ databaseUrl });
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
    track(worker, loop);

    // Act
    loop.start();
    const failures = (): Record<string, unknown>[] => worker.logLines().filter((line) => line['msg'] === 'outbox batch failed');
    await waitUntil(() => Promise.resolve(failures().length >= 2), { timeoutMs: TEST_WAIT_MS, what: 'two failed ticks' });
    await loop.stop();

    // Assert
    for (const line of failures()) {
      expect(line['level']).toBe(LEVEL_ERROR);
      expect(line['error']).toEqual(expect.any(String));
    }
    expect(worker.rawLines.join('')).not.toContain(SECRET_PASSWORD);
  });

  it('stops ticking after stop(): no further failure logs appear', async () => {
    // Arrange
    const closedPort = await freePort();
    const worker = buildTestWorker({ databaseUrl: `postgresql://orders:pw@127.0.0.1:${closedPort}/orders` });
    const loop = startLoop(worker);
    await waitUntil(() => Promise.resolve(worker.logLines().some((line) => line['msg'] === 'outbox batch failed')), { timeoutMs: TEST_WAIT_MS, what: 'first failed tick' });

    // Act
    await loop.stop();
    const logged = worker.rawLines.length;
    await pause(POLL_INTERVAL_MS * 4);

    // Assert
    expect(worker.rawLines.length).toBe(logged);
  });
});

describe('worker loop stop()', () => {
  it('waits for the in-flight batch, finishes it, and processes nothing afterwards', async () => {
    // Arrange: a held table lock makes the worker's claim query block mid-tick.
    const inFlight = await insertCreated(1);
    lock = await holdOutboxLock();
    const worker = buildTestWorker();
    const loop = startLoop(worker);
    await waitUntil(async () => (await blockedOutboxQueries()) >= 1, { timeoutMs: TEST_WAIT_MS, what: 'worker blocked on claim' });

    // Act
    let stopResolved = false;
    const stopping = (async (): Promise<void> => {
      await loop.stop();
      stopResolved = true;
    })();
    await pause(POLL_INTERVAL_MS * 4);
    const resolvedWhileLocked = stopResolved;
    await lock.release();
    lock = undefined;
    await stopping;

    // Assert
    expect(resolvedWhileLocked).toBe(false);
    expect(await isProcessed(inFlight)).toBe(true);
    const late = await insertCreated(2);
    await pause(POLL_INTERVAL_MS * 3);
    expect(await isProcessed(late)).toBe(false);
  });

  it('is idempotent: repeated and concurrent stop() calls all resolve', async () => {
    // Arrange
    const worker = buildTestWorker();
    const loop = startLoop(worker);

    // Act
    await Promise.all([loop.stop(), loop.stop()]);
    await loop.stop();

    // Assert
    const id = await insertCreated(1);
    await pause(POLL_INTERVAL_MS * 3);
    expect(await isProcessed(id)).toBe(false);
  });

  it('resolves when stop() is called before start()', async () => {
    // Arrange
    const worker = buildTestWorker();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
    track(worker, loop);

    // Act
    const stopped = loop.stop();

    // Assert
    await expect(stopped).resolves.toBeUndefined();
  });
});

describe('worker loop outbox cleanup', () => {
  it('runs the first cleanup one interval after start(), not at start', async () => {
    // Arrange
    await insertProcessedEvents(1, EXPIRED_AGE_SECONDS);
    const worker = buildTestWorker();
    const startedAt = Date.now();

    // Act
    startCleanupLoop(worker);
    await waitUntil(async () => (await countOutbox()) === 0, { timeoutMs: TEST_WAIT_MS, what: 'expired event deleted' });

    // Assert
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(CLEANUP_INTERVAL_MS);
    const [firstRun] = cleanupLines(worker, 'outbox cleanup finished');
    expect(firstRun).toMatchObject({ level: LEVEL_INFO, deleted: 1 });
  });

  it('keeps running every interval: an event that expires later is deleted by a later run', async () => {
    // Arrange
    await insertProcessedEvents(1, EXPIRED_AGE_SECONDS);
    const worker = buildTestWorker();
    startCleanupLoop(worker);
    await waitUntil(async () => (await countOutbox()) === 0, { timeoutMs: TEST_WAIT_MS, what: 'first expired event deleted' });

    // Act
    await insertProcessedEvents(2, EXPIRED_AGE_SECONDS);
    await waitUntil(async () => (await countOutbox()) === 0, { timeoutMs: TEST_WAIT_MS, what: 'later expired events deleted' });

    // Assert
    expect(cleanupLines(worker, 'outbox cleanup finished').map((line) => line['deleted'])).toEqual(expect.arrayContaining([1, 2]));
  });

  it('never deletes an unprocessed event', async () => {
    // Arrange
    // attempts above maxAttempts: a dead event, never claimed and never processed
    const pending = await insertRawEvent({ type: 'order.created', payload: {}, attempts: 100 });
    const worker = buildTestWorker();

    // Act
    startCleanupLoop(worker);
    await waitUntil(() => Promise.resolve(cleanupLines(worker, 'outbox cleanup finished').length >= 1), {
      timeoutMs: TEST_WAIT_MS,
      what: 'one cleanup run',
    });

    // Assert
    expect(await readOutbox()).toEqual([pending]);
  });

  it('logs "outbox cleanup failed" while Postgres is unreachable and keeps scheduling runs', async () => {
    // Arrange
    const closedPort = await freePort();
    const worker = buildTestWorker({ databaseUrl: `postgresql://orders:${SECRET_PASSWORD}@127.0.0.1:${closedPort}/orders` });

    // Act
    const loop = startCleanupLoop(worker);
    await waitUntil(() => Promise.resolve(cleanupLines(worker, 'outbox cleanup failed').length >= 2), {
      timeoutMs: TEST_WAIT_MS,
      what: 'two failed cleanups',
    });
    await loop.stop();

    // Assert
    for (const line of cleanupLines(worker, 'outbox cleanup failed')) {
      expect(line['level']).toBe(LEVEL_ERROR);
      expect(line['error']).toEqual(expect.any(String));
    }
    expect(worker.rawLines.join('')).not.toContain(SECRET_PASSWORD);
  });

  it('stop() before the first interval cancels the cleanup: nothing is deleted afterwards', async () => {
    // Arrange
    await insertProcessedEvents(1, EXPIRED_AGE_SECONDS);
    const worker = buildTestWorker();
    const loop = startCleanupLoop(worker);

    // Act
    await loop.stop();
    await pause(CLEANUP_INTERVAL_MS * 2);

    // Assert
    expect(await countOutbox()).toBe(1);
    expect(cleanupLines(worker, 'outbox cleanup finished')).toEqual([]);
  });

  it('stop() during a cleanup waits for the running batch, then starts no further batch', async () => {
    // Arrange: a held table lock blocks the worker's claim and then the cleanup's first DELETE
    await insertProcessedEvents(2 * CLEANUP_BATCH_SIZE + 1, EXPIRED_AGE_SECONDS);
    lock = await holdOutboxLock();
    const worker = buildTestWorker();
    const loop = startCleanupLoop(worker);
    await waitUntil(async () => (await blockedOutboxQueries()) >= 2, { timeoutMs: TEST_WAIT_MS, what: 'claim and cleanup blocked' });

    // Act
    let stopResolved = false;
    const stopping = (async (): Promise<void> => {
      await loop.stop();
      stopResolved = true;
    })();
    await pause(POLL_INTERVAL_MS * 4);
    const resolvedWhileLocked = stopResolved;
    await lock.release();
    lock = undefined;
    await stopping;

    // Assert
    expect(resolvedWhileLocked).toBe(false);
    expect(await countOutbox()).toBe(CLEANUP_BATCH_SIZE + 1);
    expect(cleanupLines(worker, 'outbox cleanup finished').map((line) => line['deleted'])).toEqual([CLEANUP_BATCH_SIZE]);
  });
});
