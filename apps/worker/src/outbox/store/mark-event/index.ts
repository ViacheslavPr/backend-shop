import type { Tx } from '../../../types.ts';

export async function markProcessed(tx: Tx, id: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE outbox_events SET processed_at = clock_timestamp()
    WHERE id = ${id}::uuid AND processed_at IS NULL`;
}

/** Returns the new attempts value. */
export async function markFailed(tx: Tx, id: string, lastError: string): Promise<number> {
  const rows = await tx.$queryRaw<{ attempts: number }[]>`
    UPDATE outbox_events SET attempts = attempts + 1, last_error = ${lastError}
    WHERE id = ${id}::uuid
    RETURNING attempts`;
  const [updated] = rows;
  if (updated === undefined) {
    throw new Error(`outbox event ${id} not found`);
  }
  return updated.attempts;
}
