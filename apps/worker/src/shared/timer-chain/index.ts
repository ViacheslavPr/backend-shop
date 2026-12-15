import type { TickScheduler, TimerChain, TimerChainPass } from '../../types.ts';

function nothingScheduled(): void {}

/**
 * Runs `pass` on a single timer chain: each pass schedules the next one after the delay it resolves to, so passes
 * never overlap. Further start() calls are no-ops. stop() cancels a pending pass, aborts the signal a running pass got
 * and waits for it; nothing is scheduled after that.
 */
export function createTimerChain(schedule: TickScheduler, pass: TimerChainPass): TimerChain {
  const stopping = new AbortController();
  let isStarted = false;
  let cancelScheduledPass: () => void = nothingScheduled;
  let inFlightPass: Promise<void> = Promise.resolve();

  async function runPass(): Promise<void> {
    schedulePass(await pass(stopping.signal));
  }

  function schedulePass(delayMs: number): void {
    if (stopping.signal.aborted) return;
    cancelScheduledPass = schedule(() => {
      inFlightPass = runPass();
    }, delayMs);
  }

  return {
    start: (firstDelayMs) => {
      if (isStarted) return;
      isStarted = true;
      schedulePass(firstDelayMs);
    },
    stop: async () => {
      stopping.abort();
      cancelScheduledPass();
      await inFlightPass;
    },
  };
}
