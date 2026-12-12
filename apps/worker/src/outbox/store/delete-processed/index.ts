import type { PrismaClient } from '@orders/core';

/** Rows per DELETE: each statement stays short and holds few row locks. */
export const CLEANUP_BATCH_SIZE = 1_000;

/**
 * Deletes one batch of events processed before the retention window and returns how many it deleted. Unprocessed
 * events (pending and dead) are never deleted. Rows another transaction holds are skipped, not waited for.
 */
export async function deleteProcessedBatch(prisma: PrismaClient, retentionHours: number): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM outbox_events WHERE id IN (
      SELECT id FROM outbox_events
      WHERE processed_at < now() - make_interval(hours => ${retentionHours}::int)
      LIMIT ${CLEANUP_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED)`;
}
