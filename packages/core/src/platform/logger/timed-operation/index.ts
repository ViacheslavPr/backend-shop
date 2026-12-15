import { startTimer } from '../duration/index.ts';
import type { DebugLog, OperationFields, OperationOutcome } from '../types.ts';

/** Static messages: what ran is in the `operation` field, so `jq 'select(.operation == "order.create")'` finds it. */
export const OPERATION_STARTED_MESSAGE = 'operation started';
export const OPERATION_FINISHED_MESSAGE = 'operation finished';

/**
 * Runs `run` between a debug start line and a debug finish line with `outcome` and `durationMs`; a failure is logged as
 * `outcome: 'failure'` and rethrown unchanged (the error itself is logged where it is answered).
 */
export async function timedOperation<T>(log: DebugLog, fields: OperationFields, run: () => Promise<T>): Promise<T> {
  log.debug(fields, OPERATION_STARTED_MESSAGE);
  const elapsedMs = startTimer();
  let outcome: OperationOutcome = 'failure';
  try {
    const result = await run();
    outcome = 'success';
    return result;
  } finally {
    log.debug({ ...fields, outcome, durationMs: elapsedMs() }, OPERATION_FINISHED_MESSAGE);
  }
}
