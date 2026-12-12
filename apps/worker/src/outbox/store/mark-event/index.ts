import type { Tx } from '../../../types.ts';

/** Pause after the first failure; each further failure doubles it. */
export const RETRY_BASE_DELAY_SECONDS = 2;
/** The pause stops growing here (10 minutes). */
export const MAX_RETRY_DELAY_SECONDS = 600;
// The first exponent whose delay reaches the cap (9: 2 * 2^9 = 1024 s >= 600 s); a larger one changes nothing.
const RETRY_EXPONENT_CAP = Math.ceil(Math.log2(MAX_RETRY_DELAY_SECONDS / RETRY_BASE_DELAY_SECONDS));

export async function markProcessed(tx: Tx, id: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE outbox_events SET processed_at = clock_timestamp()
    WHERE id = ${id}::uuid AND processed_at IS NULL`;
}

/**
 * Counts the failure and pauses the event: the claim skips it until next_attempt_at. Returns the new attempts value.
 * In SET, `attempts` is the value before this failure (new attempts - 1), so the n-th failure waits BASE * 2^(n-1) s.
 * The exponent is capped before power(): 2^attempts overflows float8 past about 1023 attempts, whatever MAX_ATTEMPTS is;
 * the outer least() then caps the seconds.
 */
export async function markFailed(tx: Tx, id: string, lastError: string): Promise<number> {
  const rows = await tx.$queryRaw<{ attempts: number }[]>`
    UPDATE outbox_events SET
      attempts = attempts + 1,
      last_error = ${lastError},
      next_attempt_at = clock_timestamp()
        + least(${RETRY_BASE_DELAY_SECONDS}::float8 * power(2, least(attempts, ${RETRY_EXPONENT_CAP}::int)), ${MAX_RETRY_DELAY_SECONDS}::float8) * interval '1 second'
    WHERE id = ${id}::uuid
    RETURNING attempts`;
  const [updated] = rows;
  if (updated === undefined) {
    throw new Error(`outbox event ${id} not found`);
  }
  return updated.attempts;
}
