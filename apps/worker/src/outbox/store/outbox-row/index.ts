import type { OutboxRow, RawOutboxRow } from '../../../types.ts';

export function toOutboxRow(raw: RawOutboxRow): OutboxRow {
  return {
    id: raw.id,
    type: raw.type,
    version: raw.version,
    payload: raw.payload,
    occurredAt: raw.occurred_at,
    attempts: raw.attempts,
    requestId: raw.request_id,
  };
}
