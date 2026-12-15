import type { WorkerDeps, WorkerSettings } from '../../../types.ts';
import { processBatch } from '../process-batch/index.ts';

/**
 * Repeats while batches come back full and clean; a failure waits for the next tick (no hot loop on a bad event).
 * An aborted signal stops the loop between batches, never inside one.
 */
export async function drain(deps: WorkerDeps, settings: WorkerSettings, signal?: AbortSignal): Promise<void> {
  let result = await processBatch(deps, settings);
  // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- the signal is aborted from outside during each await
  while (result.claimed === settings.batchSize && result.failed === 0 && signal?.aborted !== true) {
    result = await processBatch(deps, settings);
  }
}
