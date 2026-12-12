import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEVEL_INFO, TEST_POLL_MS, TEST_WAIT_MS, truncateAll } from '@orders/core/testing';
import { createCleanupSchedule } from './index.ts';
import type { Schedule } from '../../../types.ts';
import { CLEANUP_BATCH_SIZE } from '../../store/delete-processed/index.ts';
import { buildTestWorker } from '../../../testing/build-test-worker/index.ts';
import type { TestWorker } from '../../../testing/build-test-worker/index.ts';
import { createManualScheduler } from '../../../testing/manual-scheduler/index.ts';
import type { ManualScheduler } from '../../../testing/manual-scheduler/index.ts';
import { blockedOutboxQueries, holdOutboxLock } from '../../../testing/outbox-lock/index.ts';
import type { OutboxLock } from '../../../testing/outbox-lock/index.ts';
import { countOutbox, insertProcessedEvents } from '../../../testing/outbox-rows/index.ts';
import { EXPIRED_AGE_SECONDS, TEST_RETENTION_HOURS } from '../../../testing/retention/index.ts';
import { waitUntil } from '../../../testing/wait-until/index.ts';

interface ScheduleUnderTest {
  readonly worker: TestWorker;
  readonly scheduler: ManualScheduler;
  readonly schedule: Schedule;
}

const cleanups: Array<() => Promise<void>> = [];
let lock: OutboxLock | undefined;

function buildSchedule(): ScheduleUnderTest {
  const worker = buildTestWorker();
  const scheduler = createManualScheduler();
  const schedule = createCleanupSchedule(worker.deps, { ...worker.settings, outboxRetentionHours: TEST_RETENTION_HOURS }, scheduler.schedule);
  cleanups.push(async () => {
    await schedule.stop();
    await worker.close();
  });
  return { worker, scheduler, schedule };
}

function finishedRuns(worker: TestWorker): Record<string, unknown>[] {
  return worker.logLines().filter((line) => line['msg'] === 'outbox cleanup finished');
}

beforeEach(async () => {
  await truncateAll();
});

afterEach(async () => {
  await lock?.release();
  lock = undefined;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('createCleanupSchedule', () => {
  it('start() schedules one run an interval later; a second start() schedules nothing more', () => {
    // Arrange
    const { worker, scheduler, schedule } = buildSchedule();

    // Act
    schedule.start();
    schedule.start();

    // Assert
    expect(scheduler.scheduled.map((run) => run.delayMs)).toEqual([worker.settings.outboxCleanupIntervalMs]);
  });

  it('after a run, schedules the next one an interval later and logs what it deleted', async () => {
    // Arrange
    await insertProcessedEvents(2, EXPIRED_AGE_SECONDS);
    const { worker, scheduler, schedule } = buildSchedule();
    schedule.start();

    // Act
    const [nextDelayMs] = await scheduler.runTicks(1);

    // Assert
    expect(nextDelayMs).toBe(worker.settings.outboxCleanupIntervalMs);
    expect(await countOutbox()).toBe(0);
    expect(finishedRuns(worker)).toEqual([expect.objectContaining({ level: LEVEL_INFO, deleted: 2 })]);
  });

  it('stop() before the first run cancels it: nothing is deleted and nothing else is scheduled', async () => {
    // Arrange
    await insertProcessedEvents(1, EXPIRED_AGE_SECONDS);
    const { worker, scheduler, schedule } = buildSchedule();
    schedule.start();

    // Act
    await schedule.stop();

    // Assert
    expect(scheduler.scheduled.map((run) => run.isCancelled())).toEqual([true]);
    expect(await countOutbox()).toBe(1);
    expect(finishedRuns(worker)).toEqual([]);
  });

  it('stop() during a run waits for the running batch, deletes no further batch and schedules no next run', async () => {
    // Arrange: a SHARE lock holds the first DELETE
    await insertProcessedEvents(2 * CLEANUP_BATCH_SIZE + 1, EXPIRED_AGE_SECONDS);
    lock = await holdOutboxLock('SHARE');
    const { worker, scheduler, schedule } = buildSchedule();
    schedule.start();
    scheduler.scheduled[0]?.run();
    await waitUntil(async () => (await blockedOutboxQueries()) >= 1, { timeoutMs: TEST_WAIT_MS, what: 'cleanup DELETE blocked' });

    // Act
    let isStopResolved = false;
    const stopping = (async (): Promise<void> => {
      await schedule.stop();
      isStopResolved = true;
    })();
    await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
    const wasResolvedWhileLocked = isStopResolved;
    await lock.release();
    lock = undefined;
    await stopping;

    // Assert
    expect(wasResolvedWhileLocked).toBe(false);
    expect(await countOutbox()).toBe(CLEANUP_BATCH_SIZE + 1);
    expect(finishedRuns(worker).map((line) => line['deleted'])).toEqual([CLEANUP_BATCH_SIZE]);
    expect(scheduler.scheduled).toHaveLength(1);
  });

  it('stop() after a run cancels the next scheduled run and schedules nothing more', async () => {
    // Arrange
    const { scheduler, schedule } = buildSchedule();
    schedule.start();
    await scheduler.runTicks(1);

    // Act
    await schedule.stop();

    // Assert
    expect(scheduler.scheduled.map((run) => run.isCancelled())).toEqual([false, true]);
  });
});
