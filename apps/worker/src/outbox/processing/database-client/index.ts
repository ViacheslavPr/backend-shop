import { createPrismaClient } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import { BATCH_TRANSACTION_TIMEOUT_MS } from '../process-batch/index.ts';

/**
 * The worker's statement_timeout: as long as the batch transaction. A statement cannot usefully outlive the transaction
 * it runs in, so the server never cuts off a batch the transaction timeout would still allow, while a stuck statement
 * is still cancelled and its connection freed. The APIs' shorter DATABASE_STATEMENT_TIMEOUT_MS would.
 */
export const WORKER_STATEMENT_TIMEOUT_MS = BATCH_TRANSACTION_TIMEOUT_MS;

/** The worker's Prisma client: the shared one, with the worker's statement timeout. */
export function createWorkerPrismaClient(databaseUrl: string): PrismaClient {
  return createPrismaClient(databaseUrl, { statementTimeoutMs: WORKER_STATEMENT_TIMEOUT_MS });
}
