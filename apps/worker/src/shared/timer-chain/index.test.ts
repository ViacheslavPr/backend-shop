import { describe, expect, it } from 'vitest';
import { deferred } from '@orders/core/testing';
import { createTimerChain } from './index.ts';
import { createManualScheduler } from '../../testing/manual-scheduler/index.ts';

const FIRST_DELAY_MS = 5;
const NEXT_DELAY_MS = 70;

/** Lets every pending promise reaction run, so a resolved pass has scheduled its successor. */
async function nextEventLoopTurn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe('createTimerChain', () => {
  it('schedules the first pass once, however often start() is called', () => {
    // Arrange
    const scheduler = createManualScheduler();
    const chain = createTimerChain(scheduler.schedule, async () => NEXT_DELAY_MS);

    // Act
    chain.start(FIRST_DELAY_MS);
    chain.start(FIRST_DELAY_MS);

    // Assert
    expect(scheduler.scheduled.map(({ delayMs }) => delayMs)).toEqual([FIRST_DELAY_MS]);
  });

  it('schedules the next pass only when the running one resolves, after the delay it resolved to', async () => {
    // Arrange
    const scheduler = createManualScheduler();
    const gate = deferred<number>();
    const chain = createTimerChain(scheduler.schedule, async () => gate.promise);
    chain.start(FIRST_DELAY_MS);

    // Act: the pass is running and has not resolved yet
    scheduler.scheduled[0]?.run();
    await Promise.resolve();
    const whileRunning = scheduler.scheduled.length;
    gate.resolve(NEXT_DELAY_MS);
    await nextEventLoopTurn();
    await chain.stop();

    // Assert: nothing overlapped the running pass; it named the next delay, and stop() came after it was scheduled
    expect(whileRunning).toBe(1);
    expect(scheduler.scheduled.map(({ delayMs }) => delayMs)).toEqual([FIRST_DELAY_MS, NEXT_DELAY_MS]);
    expect(scheduler.scheduled.map(({ isCancelled }) => isCancelled())).toEqual([false, true]);
  });

  it('stop() during a pass aborts its signal, waits for it and schedules nothing after it', async () => {
    // Arrange
    const scheduler = createManualScheduler();
    const gate = deferred();
    const seen: boolean[] = [];
    const chain = createTimerChain(scheduler.schedule, async (signal) => {
      await gate.promise;
      seen.push(signal.aborted);
      return NEXT_DELAY_MS;
    });
    chain.start(FIRST_DELAY_MS);
    scheduler.scheduled[0]?.run();

    // Act
    const stopped = chain.stop();
    gate.resolve();
    await stopped;

    // Assert
    expect(seen).toEqual([true]);
    expect(scheduler.scheduled.map(({ delayMs }) => delayMs)).toEqual([FIRST_DELAY_MS]);
  });

  it('stop() cancels a pending pass', async () => {
    // Arrange
    const scheduler = createManualScheduler();
    const chain = createTimerChain(scheduler.schedule, async () => NEXT_DELAY_MS);
    chain.start(FIRST_DELAY_MS);

    // Act
    await chain.stop();

    // Assert
    expect(scheduler.scheduled.map(({ isCancelled }) => isCancelled())).toEqual([true]);
  });

  it('stop() before start() resolves, and a later start() schedules nothing', async () => {
    // Arrange
    const scheduler = createManualScheduler();
    const chain = createTimerChain(scheduler.schedule, async () => NEXT_DELAY_MS);

    // Act
    await chain.stop();
    chain.start(FIRST_DELAY_MS);

    // Assert
    expect(scheduler.scheduled).toEqual([]);
  });
});
