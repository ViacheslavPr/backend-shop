import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testDatabaseUrl, testPrisma, truncateAll } from '@orders/core/testing';
import { LEVEL_ERROR, LEVEL_INFO, TEST_WAIT_MS, freePort } from '@orders/core/testing';
import { BATCH_FAILED_MESSAGE, MAX_FAILURE_BACKOFF_MS, createWorkerLoop } from './index.ts';
import { MAX_POLL_INTERVAL_MS } from '../../../config/index.ts';
import type { WorkerLoop } from '../../../types.ts';
import { buildTestWorker } from '../../../testing/build-test-worker/index.ts';
import type { TestWorker } from '../../../testing/build-test-worker/index.ts';
import { blockedOutboxQueries, holdOutboxLock } from '../../../testing/outbox-lock/index.ts';
import type { OutboxLock } from '../../../testing/outbox-lock/index.ts';
import { countOutbox, insertProcessedEvents, insertRawEvent, readOutbox } from '../../../testing/outbox-rows/index.ts';
import { createManualScheduler } from '../../../testing/manual-scheduler/index.ts';
import { CLEANUP_BATCH_SIZE } from '../../store/delete-processed/index.ts';
import { waitUntil } from '../../../testing/wait-until/index.ts';
import { EXPIRED_AGE_SECONDS, TEST_RETENTION_HOURS } from '../../../testing/retention/index.ts';

const POLL_INTERVAL_MS = 50;
const CLEANUP_INTERVAL_MS = 250;
const SECRET_PASSWORD = 'pw-must-not-leak-9f3a';
// Never waited out: the manual scheduler only records it, so it is chosen to make the doubling steps easy to read.
const BACKOFF_POLL_MS = 2_000;
// A worker connection gives up on a held table lock this fast, so a held lock turns every tick into a real DB error.
const WORKER_LOCK_TIMEOUT_MS = 100;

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

async function unreachableDatabaseUrl(password = 'pw'): Promise<string> {
  return `postgresql://orders:${password}@127.0.0.1:${await freePort()}/orders`;
}

/** The test database, but a query waiting on a lock fails after WORKER_LOCK_TIMEOUT_MS instead of waiting. */
function lockTimeoutDatabaseUrl(): string {
  const url = new URL(testDatabaseUrl);
  url.searchParams.set('options', `-c lock_timeout=${WORKER_LOCK_TIMEOUT_MS}`);
  return url.toString();
}

function failedTicks(worker: TestWorker): Record<string, unknown>[] {
  return worker.logLines().filter((line) => line['msg'] === BATCH_FAILED_MESSAGE);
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
    const worker = buildTestWorker({ databaseUrl: await unreachableDatabaseUrl(SECRET_PASSWORD) });
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: POLL_INTERVAL_MS });
    track(worker, loop);

    // Act
    loop.start();
    await waitUntil(() => Promise.resolve(failedTicks(worker).length >= 2), { timeoutMs: TEST_WAIT_MS, what: 'two failed ticks' });
    await loop.stop();

    // Assert
    for (const line of failedTicks(worker)) {
      expect(line['level']).toBe(LEVEL_ERROR);
      expect(line['error']).toEqual(expect.any(String));
    }
    expect(worker.rawLines.join('')).not.toContain(SECRET_PASSWORD);
  });

  it('stops ticking after stop(): no further failure logs appear', async () => {
    // Arrange
    const worker = buildTestWorker({ databaseUrl: await unreachableDatabaseUrl() });
    const loop = startLoop(worker);
    await waitUntil(() => Promise.resolve(failedTicks(worker).length >= 1), { timeoutMs: TEST_WAIT_MS, what: 'first failed tick' });

    // Act
    await loop.stop();
    const logged = worker.rawLines.length;
    await pause(POLL_INTERVAL_MS * 4);

    // Assert
    expect(worker.rawLines.length).toBe(logged);
  });
});

describe('worker loop failure backoff', () => {
  it('doubles the wait after each consecutive failed tick and holds it at MAX_FAILURE_BACKOFF_MS', async () => {
    // Arrange
    const worker = buildTestWorker({ databaseUrl: await unreachableDatabaseUrl() });
    const clock = createManualScheduler();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: BACKOFF_POLL_MS }, clock.schedule);
    track(worker, loop);

    // Act
    loop.start();
    const delays = await clock.runTicks(6);

    // Assert
    expect(clock.scheduled[0]?.delayMs).toBe(0);
    expect(delays).toEqual([
      BACKOFF_POLL_MS * 2,
      BACKOFF_POLL_MS * 4,
      BACKOFF_POLL_MS * 8,
      MAX_FAILURE_BACKOFF_MS,
      MAX_FAILURE_BACKOFF_MS,
      MAX_FAILURE_BACKOFF_MS,
    ]);
    expect(failedTicks(worker).map((line) => line['level'])).toEqual(Array.from({ length: 6 }, () => LEVEL_ERROR));
  });

  it('never waits less than the poll interval when the poll interval is above the cap (60000 ms)', async () => {
    // Arrange
    const worker = buildTestWorker({ databaseUrl: await unreachableDatabaseUrl() });
    const clock = createManualScheduler();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: MAX_POLL_INTERVAL_MS }, clock.schedule);
    track(worker, loop);

    // Act
    loop.start();
    const delays = await clock.runTicks(3);

    // Assert
    expect(delays).toEqual([MAX_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS]);
  });

  it('goes back to the poll interval after a successful tick, and the next failure starts doubling from it again', async () => {
    // Arrange: a held table lock makes the worker's claim fail on its lock timeout; releasing it lets the tick succeed.
    const id = await insertCreated(1);
    lock = await holdOutboxLock();
    const worker = buildTestWorker({ databaseUrl: lockTimeoutDatabaseUrl() });
    const clock = createManualScheduler();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: BACKOFF_POLL_MS }, clock.schedule);
    track(worker, loop);
    loop.start();

    // Act
    const whileLocked = await clock.runTicks(2);
    await lock.release();
    lock = undefined;
    const afterSuccess = await clock.runTicks(1);
    const processedBySuccess = await isProcessed(id);
    lock = await holdOutboxLock();
    const afterNextFailure = await clock.runTicks(1);

    // Assert
    expect(whileLocked).toEqual([BACKOFF_POLL_MS * 2, BACKOFF_POLL_MS * 4]);
    expect(afterSuccess).toEqual([BACKOFF_POLL_MS]);
    expect(processedBySuccess).toBe(true);
    expect(afterNextFailure).toEqual([BACKOFF_POLL_MS * 2]);
    expect(failedTicks(worker)).toHaveLength(3);
  });

  it('stop() during a backoff wait cancels the pending tick and schedules nothing more', async () => {
    // Arrange
    const worker = buildTestWorker({ databaseUrl: await unreachableDatabaseUrl() });
    const clock = createManualScheduler();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: BACKOFF_POLL_MS }, clock.schedule);
    track(worker, loop);
    loop.start();
    await clock.runTicks(1);
    const waiting = clock.scheduled.at(-1);

    // Act
    await loop.stop();

    // Assert
    expect(waiting?.delayMs).toBe(BACKOFF_POLL_MS * 2);
    expect(waiting?.isCancelled()).toBe(true);
    expect(clock.scheduled).toHaveLength(2);
    expect(failedTicks(worker)).toHaveLength(1);
  });

  it('stop() while a tick is failing schedules nothing after it', async () => {
    // Arrange
    const worker = buildTestWorker({ databaseUrl: await unreachableDatabaseUrl() });
    const clock = createManualScheduler();
    const loop = createWorkerLoop(worker.deps, { ...worker.settings, pollIntervalMs: BACKOFF_POLL_MS }, clock.schedule);
    track(worker, loop);
    loop.start();
    const scheduledBefore = clock.scheduled.length;

    // Act: the tick is started but not awaited, so stop() lands while its query is still failing.
    clock.scheduled.at(-1)?.run();
    await loop.stop();

    // Assert
    expect(clock.scheduled).toHaveLength(scheduledBefore);
    expect(failedTicks(worker)).toHaveLength(1);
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
    // The log line comes after the DELETE commits, so wait for the line, not for the empty table.
    await waitUntil(() => Promise.resolve(cleanupLines(worker, 'outbox cleanup finished').some((line) => line['deleted'] === 2)), {
      timeoutMs: TEST_WAIT_MS,
      what: 'later expired events deleted',
    });

    // Assert
    expect(await countOutbox()).toBe(0);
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
    // Arrange: a SHARE lock blocks the cleanup's first DELETE but not the claim (FOR UPDATE), so only the cleanup is
    // running when stop() is called
    await insertProcessedEvents(2 * CLEANUP_BATCH_SIZE + 1, EXPIRED_AGE_SECONDS);
    lock = await holdOutboxLock('SHARE');
    const worker = buildTestWorker();
    const loop = startCleanupLoop(worker);
    await waitUntil(async () => (await blockedOutboxQueries()) >= 1, { timeoutMs: TEST_WAIT_MS, what: 'cleanup DELETE blocked' });

    // Act
    let stopResolved = false;
    const stopping = (async (): Promise<void> => {
      await loop.stop();
      stopResolved = true;
    })();
    await pause(POLL_INTERVAL_MS * 4);
    const resolvedWhileLocked = stopResolved;
    const blockedWhileStopping = await blockedOutboxQueries();
    await lock.release();
    lock = undefined;
    await stopping;

    // Assert
    expect(resolvedWhileLocked).toBe(false);
    expect(blockedWhileStopping).toBe(1);
    expect(await countOutbox()).toBe(CLEANUP_BATCH_SIZE + 1);
    expect(cleanupLines(worker, 'outbox cleanup finished').map((line) => line['deleted'])).toEqual([CLEANUP_BATCH_SIZE]);
  });
});
