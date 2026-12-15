import { describe, expect, it } from 'vitest';
import { recordingLog } from '../../../testing/redis/redis/index.ts';
import { throttledWarn } from './index.ts';

const INTERVAL_MS = 250;
const MESSAGE = 'something degraded';

function clockAt(times: readonly number[]): () => number {
  const queue = [...times];
  return () => queue.shift() ?? Number.NaN;
}

describe('throttledWarn', () => {
  it('logs the first call at once, with the context and suppressed 0', () => {
    const log = recordingLog();
    const warn = throttledWarn(log, { message: MESSAGE, intervalMs: INTERVAL_MS, now: clockAt([7 * INTERVAL_MS]) });

    warn({ reason: 'first' });

    expect(log.entries).toEqual([{ context: { reason: 'first', suppressed: 0 }, message: MESSAGE }]);
  });

  it('drops calls until the interval has passed: one before it is dropped, the one at it logs and counts the dropped', () => {
    const log = recordingLog();
    const warn = throttledWarn(log, {
      message: MESSAGE,
      intervalMs: INTERVAL_MS,
      now: clockAt([0, 1, INTERVAL_MS - 1, INTERVAL_MS]),
    });

    warn({ call: 1 });
    warn({ call: 2 });
    warn({ call: 3 });
    warn({ call: 4 });

    expect(log.entries).toEqual([
      { context: { call: 1, suppressed: 0 }, message: MESSAGE },
      { context: { call: 4, suppressed: 2 }, message: MESSAGE },
    ]);
  });

  it('starts a new interval and a new count after each warning', () => {
    const log = recordingLog();
    const warn = throttledWarn(log, {
      message: MESSAGE,
      intervalMs: INTERVAL_MS,
      now: clockAt([0, INTERVAL_MS, INTERVAL_MS + 1, 2 * INTERVAL_MS - 1, 2 * INTERVAL_MS]),
    });

    for (const call of [1, 2, 3, 4, 5]) warn({ call });

    expect(log.entries).toEqual([
      { context: { call: 1, suppressed: 0 }, message: MESSAGE },
      { context: { call: 2, suppressed: 0 }, message: MESSAGE },
      { context: { call: 5, suppressed: 2 }, message: MESSAGE },
    ]);
  });
});
