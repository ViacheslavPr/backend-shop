import { decodeEvent } from '../../../events/decode-event/index.ts';
import { handleEvent } from '../../../events/handle-event/index.ts';
import { describeFailure } from '../../../shared/describe-failure/index.ts';
import type { Logger } from '@orders/core';
import type { BatchResult, EventContext, OutboxRow, PendingLogs, WorkerDeps, WorkerSettings } from '../../../types.ts';
import { claimBatch } from '../../store/claim-batch/index.ts';
import { markFailed, markProcessed } from '../../store/mark-event/index.ts';

/**
 * The batch transaction timeout, given to every interactive transaction by the worker's client
 * (createWorkerPrismaClient). Prisma's default is too short: the worst case is MAX_BATCH_SIZE events each waiting out
 * the Redis command timeout.
 */
export const BATCH_TRANSACTION_TIMEOUT_MS = 30_000;
/** Logged when a handler fails and the event will be retried. */
export const EVENT_FAILED_MESSAGE = 'outbox event failed';
/** Logged when a handler fails for the last allowed attempt: the event is dead. */
export const EVENT_DEAD_MESSAGE = 'outbox event dead';

async function recordFailure(context: EventContext, row: OutboxRow, error: unknown): Promise<void> {
  const lastError = describeFailure(error);
  const attempts = await markFailed(context.tx, row.id, lastError);
  const fields = { eventId: row.id, type: row.type, attempts, lastError };
  context.logs.push(
    attempts < context.maxAttempts
      ? { level: 'warn', fields, message: EVENT_FAILED_MESSAGE }
      : { level: 'error', fields, message: EVENT_DEAD_MESSAGE },
  );
}

/** Returns whether the event was handled. Only decode/handle errors are caught; DB errors roll the batch back. */
async function processEvent(context: EventContext, row: OutboxRow): Promise<boolean> {
  try {
    await handleEvent(context.deps, decodeEvent(row));
  } catch (error: unknown) {
    await recordFailure(context, row, error);
    return false;
  }
  await markProcessed(context.tx, row.id);
  context.logs.push({ level: 'debug', fields: { eventId: row.id, type: row.type }, message: 'outbox event processed' });
  return true;
}

async function processRows(context: EventContext, rows: readonly OutboxRow[]): Promise<BatchResult> {
  let failed = 0;
  for (const row of rows) {
    const isHandled = await processEvent(context, row);
    failed += isHandled ? 0 : 1;
  }
  return { claimed: rows.length, failed };
}

function emitLogs(logger: Logger, logs: PendingLogs): void {
  for (const entry of logs) {
    logger[entry.level](entry.fields, entry.message);
  }
}

export async function processBatch(deps: WorkerDeps, settings: WorkerSettings): Promise<BatchResult> {
  const logs: PendingLogs = [];
  // No timeout of its own: the client's (BATCH_TRANSACTION_TIMEOUT_MS) applies, paired with its statement timeout.
  const result = await deps.prisma.$transaction(async (tx) => {
    const rows = await claimBatch(tx, settings);
    return processRows({ deps, tx, logs, maxAttempts: settings.maxAttempts }, rows);
  });
  emitLogs(deps.logger, logs);
  return result;
}
