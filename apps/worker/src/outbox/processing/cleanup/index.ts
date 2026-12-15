import type { PrismaClient } from '@orders/core';
import { CLEANUP_BATCH_SIZE, deleteProcessedBatch } from '../../store/delete-processed/index.ts';

/**
 * Deletes processed events past retention batch by batch until a batch comes back short; returns the total.
 * An aborted signal stops it between batches, never inside one.
 */
export async function cleanUpOutbox(
  prisma: PrismaClient,
  retentionHours: number,
  signal: AbortSignal,
): Promise<number> {
  let total = 0;
  let deleted = CLEANUP_BATCH_SIZE;
  while (deleted === CLEANUP_BATCH_SIZE && !signal.aborted) {
    deleted = await deleteProcessedBatch(prisma, retentionHours);
    total += deleted;
  }
  return total;
}
