import type { Tx } from '@orders/core';
import type { ClaimLimits, OutboxRow, RawOutboxRow } from '../../../types.ts';
import { toOutboxRow } from '../outbox-row/index.ts';

/** Locks the oldest unprocessed events whose retry pause is over; rows locked by another worker are skipped, not waited for. */
export async function claimBatch(tx: Tx, limits: ClaimLimits): Promise<OutboxRow[]> {
  const rows = await tx.$queryRaw<RawOutboxRow[]>`
    SELECT id, type, version, payload, occurred_at, attempts, request_id FROM outbox_events
    WHERE processed_at IS NULL AND attempts < ${limits.maxAttempts} AND next_attempt_at <= clock_timestamp()
    ORDER BY occurred_at, id
    LIMIT ${limits.batchSize}
    FOR UPDATE SKIP LOCKED`;
  return rows.map(toOutboxRow);
}
