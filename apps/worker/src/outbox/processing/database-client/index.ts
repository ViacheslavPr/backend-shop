import { createPrismaClient } from '@orders/core';
import type { CreatePrismaClientOptions, PrismaClient } from '@orders/core';
import { BATCH_TRANSACTION_TIMEOUT_MS } from '../process-batch/index.ts';

/**
 * The worker's statement_timeout: strictly below BATCH_TRANSACTION_TIMEOUT_MS, so a stuck statement is cancelled by the
 * server (the batch fails and is retried, the connection is freed) before Prisma expires the transaction around it.
 * Each worker statement is short: the claim (one SELECT … FOR UPDATE SKIP LOCKED of at most MAX_BATCH_SIZE rows), the
 * per-event UPDATEs and the cleanup DELETE of at most CLEANUP_BATCH_SIZE rows; only a lock wait could take long. The
 * APIs' shorter DATABASE_STATEMENT_TIMEOUT_MS would cut off a batch the transaction timeout still allows.
 */
export const WORKER_STATEMENT_TIMEOUT_MS = 25_000;

/**
 * The worker's Prisma client: the shared one, with the batch transaction timeout as the default of every interactive
 * transaction and the worker's statement timeout. `options` overrides them (tests scale both down, or shorten maxWait).
 */
export function createWorkerPrismaClient(databaseUrl: string, options: CreatePrismaClientOptions = {}): PrismaClient {
  return createPrismaClient(databaseUrl, {
    transactionTimeoutMs: BATCH_TRANSACTION_TIMEOUT_MS,
    statementTimeoutMs: WORKER_STATEMENT_TIMEOUT_MS,
    ...options,
  });
}
