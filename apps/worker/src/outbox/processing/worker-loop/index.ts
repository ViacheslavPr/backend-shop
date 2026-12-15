import { describeFailure } from '../../../shared/describe-failure/index.ts';
import { systemScheduler } from '../../../shared/system-scheduler/index.ts';
import { createTimerChain } from '../../../shared/timer-chain/index.ts';
import type { TickScheduler, WorkerDeps, WorkerLoop, WorkerSettings } from '../../../types.ts';
import { createCleanupSchedule } from '../cleanup-schedule/index.ts';
import { drain } from '../drain/index.ts';

const FIRST_TICK_DELAY_MS = 0;
/** Longest wait after consecutive failed ticks, unless the poll interval itself is longer. */
export const MAX_FAILURE_BACKOFF_MS = 30_000;
const BACKOFF_FACTOR = 2;
/** Logged when a whole tick fails (claim, commit or Redis); the loop backs off and retries. */
export const BATCH_FAILED_MESSAGE = 'outbox batch failed';

/** One tick: drains the outbox and answers whether it succeeded; a failure is logged, never thrown. */
async function runTick(deps: WorkerDeps, settings: WorkerSettings, signal: AbortSignal): Promise<boolean> {
  try {
    await drain(deps, settings, signal);
    return true;
  } catch (error: unknown) {
    deps.logger.error({ error: describeFailure(error) }, BATCH_FAILED_MESSAGE);
    return false;
  }
}

/**
 * The wait before the next tick: the poll interval after a success; after a failure the previous wait doubled, i.e.
 * max(poll, min(poll × 2^n, cap)) after n failed ticks in a row. Doubling stops at the ceiling, so it never overflows.
 */
function nextTickDelayMs(isSuccess: boolean, previousDelayMs: number, pollIntervalMs: number): number {
  if (isSuccess) return pollIntervalMs;
  return Math.min(previousDelayMs * BACKOFF_FACTOR, Math.max(pollIntervalMs, MAX_FAILURE_BACKOFF_MS));
}

/**
 * Polls the outbox with a single setTimeout chain (further start() calls are no-ops). A failed tick is logged and
 * retried after a wait that doubles per consecutive failure, capped at MAX_FAILURE_BACKOFF_MS and never below the poll
 * interval; a successful tick resets it to the poll interval. The outbox cleanup runs on its own schedule and stops
 * with the loop.
 */
export function createWorkerLoop(
  deps: WorkerDeps,
  settings: WorkerSettings,
  schedule: TickScheduler = systemScheduler,
): WorkerLoop {
  const cleanup = createCleanupSchedule(deps, settings);
  let delayMs = settings.pollIntervalMs;
  const ticks = createTimerChain(schedule, async (signal) => {
    delayMs = nextTickDelayMs(await runTick(deps, settings, signal), delayMs, settings.pollIntervalMs);
    return delayMs;
  });
  return {
    start: () => {
      ticks.start(FIRST_TICK_DELAY_MS);
      cleanup.start();
    },
    stop: async () => {
      await Promise.all([ticks.stop(), cleanup.stop()]);
    },
  };
}
