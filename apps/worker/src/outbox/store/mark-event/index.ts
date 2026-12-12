import type { Tx } from '../../../types.ts';

/** Pause after the first failure; each further failure doubles it. */
export const RETRY_BASE_DELAY_SECONDS = 2;
/** The pause stops growing here (10 minutes). */
export const MAX_RETRY_DELAY_SECONDS = 600;

export async function markProcessed(tx: Tx, id: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE outbox_events SET processed_at = clock_timestamp()
    WHERE id = ${id}::uuid AND processed_at IS NULL`;
}

/**
 * Counts the failure and pauses the event: the claim skips it until next_attempt_at. Returns the new attempts value.
 * In SET, `attempts` is the value before this failure (new attempts - 1), so the n-th failure waits BASE * 2^(n-1) s.
 * least() caps the seconds before they become an interval: 2 * 2^99 s would overflow it.
 */
export async function markFailed(tx: Tx, id: string, lastError: string): Promise<number> {
  const rows = await tx.$queryRaw<{ attempts: number }[]>`
    UPDATE outbox_events SET
      attempts = attempts + 1,
      last_error = ${lastError},
      next_attempt_at = clock_timestamp()
        + least(${RETRY_BASE_DELAY_SECONDS}::float8 * power(2, attempts), ${MAX_RETRY_DELAY_SECONDS}::float8) * interval '1 second'
    WHERE id = ${id}::uuid
    RETURNING attempts`;
  const [updated] = rows;
  if (updated === undefined) {
    throw new Error(`outbox event ${id} not found`);
  }
  return updated.attempts;
}
