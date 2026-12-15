import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { succeedsWithin } from './index.ts';

// Only the timers succeedsWithin uses are faked: setImmediate stays real, so a real event-loop turn can show
// whether node reported an unhandled rejection.
const TIMEOUT_MS = 100;
const LATE_BY_MS = 1;

function settleAfter(delayMs: number, outcome: 'resolve' | 'reject'): () => Promise<string> {
  return async () =>
    new Promise<string>((resolve, reject) => {
      setTimeout(() => (outcome === 'resolve' ? resolve('done') : reject(new Error('failed'))), delayMs);
    });
}

async function nextEventLoopTurn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('succeedsWithin', () => {
  it('is true when the operation resolves before the timeout, and leaves no timer behind', async () => {
    // Arrange
    const result = succeedsWithin(settleAfter(TIMEOUT_MS - LATE_BY_MS, 'resolve'), TIMEOUT_MS);

    // Act
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - LATE_BY_MS);

    // Assert
    await expect(result).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is false when the operation rejects before the timeout, and leaves no timer behind', async () => {
    // Arrange
    const result = succeedsWithin(settleAfter(TIMEOUT_MS - LATE_BY_MS, 'reject'), TIMEOUT_MS);

    // Act
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - LATE_BY_MS);

    // Assert
    await expect(result).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is false at the timeout, and the late rejection of the abandoned operation is not unhandled', async () => {
    // Arrange
    const unhandled: unknown[] = [];
    const recordUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', recordUnhandled);
    let isResultSettled = false;
    const result = succeedsWithin(settleAfter(TIMEOUT_MS + LATE_BY_MS, 'reject'), TIMEOUT_MS);
    void (async () => {
      try {
        await result;
      } finally {
        isResultSettled = true;
      }
    })();
    try {
      // Act: the timeout fires first, then the operation rejects
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      const isSettledAtTimeout = isResultSettled;
      await vi.advanceTimersByTimeAsync(LATE_BY_MS);
      await nextEventLoopTurn();

      // Assert
      expect(isSettledAtTimeout).toBe(true);
      await expect(result).resolves.toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', recordUnhandled);
    }
  });

  it('is false, without throwing, when the operation throws synchronously', async () => {
    // Arrange
    const throwsSynchronously = (): Promise<unknown> => {
      throw new Error('thrown before any promise exists');
    };

    // Act
    const result = await succeedsWithin(throwsSynchronously, TIMEOUT_MS);

    // Assert
    expect(result).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
