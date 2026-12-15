import { startTimer } from '@orders/core';
import { describeFailure } from '../../../shared/describe-failure/index.ts';
import { systemScheduler } from '../../../shared/system-scheduler/index.ts';
import { createTimerChain } from '../../../shared/timer-chain/index.ts';
import type { CleanupSettings, Schedule, TickScheduler, WorkerDeps } from '../../../types.ts';
import { cleanUpOutbox } from '../cleanup/index.ts';

/** One cleanup run: its outcome is logged, a failure never escapes. */
async function runCleanup(deps: WorkerDeps, settings: CleanupSettings, signal: AbortSignal): Promise<void> {
  const elapsedMs = startTimer();
  try {
    const deleted = await cleanUpOutbox(deps.prisma, settings.outboxRetentionHours, signal);
    deps.logger.info({ deleted, durationMs: elapsedMs() }, 'outbox cleanup finished');
  } catch (error: unknown) {
    deps.logger.error({ error: describeFailure(error) }, 'outbox cleanup failed');
  }
}

/**
 * Runs the outbox cleanup one interval after start() and then one interval after each run ends (a timer chain,
 * so runs never overlap); a failed run is logged and the next one is still scheduled. stop() cancels a pending run,
 * aborts a running cleanup between batches and waits for it.
 */
export function createCleanupSchedule(
  deps: WorkerDeps,
  settings: CleanupSettings,
  schedule: TickScheduler = systemScheduler,
): Schedule {
  const runs = createTimerChain(schedule, async (signal) => {
    await runCleanup(deps, settings, signal);
    return settings.outboxCleanupIntervalMs;
  });
  return {
    start: () => runs.start(settings.outboxCleanupIntervalMs),
    stop: runs.stop,
  };
}
