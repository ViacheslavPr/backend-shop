import { describeFailure } from '../../../shared/describe-failure/index.ts';
import type { WorkerDeps, WorkerLoop, WorkerSettings } from '../../../types.ts';
import { createCleanupSchedule } from '../cleanup-schedule/index.ts';
import { drain } from '../drain/index.ts';

const FIRST_TICK_DELAY_MS = 0;

/**
 * Polls the outbox with a single setTimeout chain (further start() calls are no-ops); a failed tick is logged and retried
 * on the next one. The outbox cleanup runs on its own schedule and stops with the loop.
 */
export function createWorkerLoop(deps: WorkerDeps, settings: WorkerSettings): WorkerLoop {
  const stopping = new AbortController();
  let isStarted = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlightTick: Promise<void> = Promise.resolve();
  const cleanup = createCleanupSchedule(deps, settings);

  async function tick(): Promise<void> {
    try {
      await drain(deps, settings, stopping.signal);
    } catch (error: unknown) {
      deps.logger.error({ error: describeFailure(error) }, 'outbox batch failed');
    }
    scheduleTick(settings.pollIntervalMs);
  }

  function scheduleTick(delayMs: number): void {
    if (stopping.signal.aborted) return;
    timer = setTimeout(() => {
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
      clearTimeout(timer);
      await Promise.all([inFlightTick, cleanup.stop()]);
    },
  };
}
