import { describeFailure } from '../../../shared/describe-failure/index.ts';
import { systemScheduler } from '../../../shared/system-scheduler/index.ts';
import type { CleanupSettings, Schedule, TickScheduler, WorkerDeps } from '../../../types.ts';
import { cleanUpOutbox } from '../cleanup/index.ts';

/**
 * Runs the outbox cleanup one interval after start() and then one interval after each run ends (a timer chain,
 * so runs never overlap); a failed run is logged and the next one is still scheduled. stop() cancels a pending run,
 * aborts a running cleanup between batches and waits for it.
 */
export function createCleanupSchedule(deps: WorkerDeps, settings: CleanupSettings, schedule: TickScheduler = systemScheduler): Schedule {
  const stopping = new AbortController();
  let isStarted = false;
  let cancelScheduledRun: () => void = () => undefined;
  let inFlightRun: Promise<void> = Promise.resolve();

  async function run(): Promise<void> {
    try {
      const deleted = await cleanUpOutbox(deps.prisma, settings.outboxRetentionHours, stopping.signal);
      deps.logger.info({ deleted }, 'outbox cleanup finished');
    } catch (error: unknown) {
      deps.logger.error({ error: describeFailure(error) }, 'outbox cleanup failed');
    }
    scheduleRun();
  }

  function scheduleRun(): void {
    if (stopping.signal.aborted) return;
    cancelScheduledRun = schedule(() => {
      inFlightRun = run();
    }, settings.outboxCleanupIntervalMs);
  }

  return {
    start: () => {
      if (isStarted) return;
      isStarted = true;
      scheduleRun();
    },
    stop: async () => {
      stopping.abort();
      cancelScheduledRun();
      await inFlightRun;
    },
  };
}
