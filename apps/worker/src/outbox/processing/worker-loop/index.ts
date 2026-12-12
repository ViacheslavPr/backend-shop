import { describeFailure } from '../../../shared/describe-failure/index.ts';
import { systemScheduler } from '../../../shared/system-scheduler/index.ts';
import type { TickScheduler, WorkerDeps, WorkerLoop, WorkerSettings } from '../../../types.ts';
import { createCleanupSchedule } from '../cleanup-schedule/index.ts';
import { drain } from '../drain/index.ts';

const FIRST_TICK_DELAY_MS = 0;
/** Longest wait after consecutive failed ticks, unless the poll interval itself is longer. */
export const MAX_FAILURE_BACKOFF_MS = 30_000;
const BACKOFF_FACTOR = 2;
/** Logged when a whole tick fails (claim, commit or Redis); the loop backs off and retries. */
export const BATCH_FAILED_MESSAGE = 'outbox batch failed';

/**
 * Polls the outbox with a single setTimeout chain (further start() calls are no-ops). A failed tick is logged and
 * retried after a wait that doubles per consecutive failure, capped at MAX_FAILURE_BACKOFF_MS and never below the poll
 * interval; a successful tick resets it to the poll interval. The outbox cleanup runs on its own schedule and stops
 * with the loop.
 */
export function createWorkerLoop(deps: WorkerDeps, settings: WorkerSettings, schedule: TickScheduler = systemScheduler): WorkerLoop {
  const stopping = new AbortController();
  let isStarted = false;
  let cancelScheduledTick: () => void = () => undefined;
  let inFlightTick: Promise<void> = Promise.resolve();
  const cleanup = createCleanupSchedule(deps, settings);
  // max(poll, min(poll × 2^n, cap)) after n failed ticks in a row: doubling stops at the ceiling, so it never overflows.
  const backoffCeilingMs = Math.max(settings.pollIntervalMs, MAX_FAILURE_BACKOFF_MS);
  let nextDelayMs = settings.pollIntervalMs;

  async function tick(): Promise<void> {
    try {
      await drain(deps, settings, stopping.signal);
      nextDelayMs = settings.pollIntervalMs;
    } catch (error: unknown) {
      deps.logger.error({ error: describeFailure(error) }, BATCH_FAILED_MESSAGE);
      nextDelayMs = Math.min(nextDelayMs * BACKOFF_FACTOR, backoffCeilingMs);
    }
    scheduleTick(nextDelayMs);
  }

  function scheduleTick(delayMs: number): void {
    if (stopping.signal.aborted) return;
    cancelScheduledTick = schedule(() => {
      inFlightTick = tick();
    }, delayMs);
  }

  return {
    start: () => {
      if (isStarted) return;
      isStarted = true;
      scheduleTick(FIRST_TICK_DELAY_MS);
      cleanup.start();
    },
    stop: async () => {
      stopping.abort();
      cancelScheduledTick();
      await Promise.all([inFlightTick, cleanup.stop()]);
    },
  };
}
