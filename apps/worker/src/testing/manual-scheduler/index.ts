import { TEST_WAIT_MS } from '@orders/core/testing';
import type { TickScheduler } from '../../types.ts';
import { waitUntil } from '../wait-until/index.ts';

export interface ScheduledTick {
  readonly delayMs: number;
  readonly run: () => void;
  readonly isCancelled: () => boolean;
}

export interface ManualScheduler {
  readonly schedule: TickScheduler;
  /** Every tick scheduled so far, oldest first; nothing runs until a test runs it. */
  readonly scheduled: readonly ScheduledTick[];
  /** Runs the latest scheduled tick `count` times in turn and returns the delay the loop asked for after each. */
  readonly runTicks: (count: number) => Promise<number[]>;
}

// Records the delays a loop asks for instead of waiting them out, so a test sees each delay exactly.
export function createManualScheduler(): ManualScheduler {
  const scheduled: ScheduledTick[] = [];

  const schedule: TickScheduler = (callback, delayMs) => {
    let isCancelled = false;
    scheduled.push({ delayMs, run: callback, isCancelled: () => isCancelled });
    return () => {
      isCancelled = true;
    };
  };

  async function runTick(): Promise<number> {
    const latest = scheduled.at(-1);
    if (latest === undefined) throw new Error('no tick is scheduled');
    const before = scheduled.length;
    latest.run();
    await waitUntil(() => Promise.resolve(scheduled.length > before), { timeoutMs: TEST_WAIT_MS, what: 'the next tick to be scheduled' });
    const next = scheduled[before];
    if (next === undefined) throw new Error('the next tick was not scheduled');
    return next.delayMs;
  }

  async function runTicks(count: number): Promise<number[]> {
    const delays: number[] = [];
    for (let run = 0; run < count; run += 1) delays.push(await runTick());
    return delays;
  }

  return { schedule, scheduled, runTicks };
}
