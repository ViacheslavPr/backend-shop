import { EVENT_VERSION, eventPayloadSchemas } from '@orders/contracts';
import type { EventType } from '@orders/contracts';
import { currentRequestId } from '../../../../platform/logger/log-context/index.ts';
import type { EventPayload } from '../../types.ts';
import type { Tx } from '../../../../platform/db/types.ts';

/**
 * Writes an event into outbox_events within the caller's transaction; the payload is validated before INSERT.
 * occurred_at is the DB default clock_timestamp() (insert time, not tx start, µs precision), so events written after
 * a row lock order correctly by (occurred_at, id). request_id is the ambient request's id (null outside a request), read
 * here rather than passed down, so no service signature carries the plumbing.
 */
async function appendOutboxEvent<T extends EventType>(tx: Tx, type: T, payload: EventPayload<T>): Promise<void> {
  const validPayload = eventPayloadSchemas[type].parse(payload);
  await tx.outboxEvent.create({
    data: { type, version: EVENT_VERSION, payload: validPayload, requestId: currentRequestId() },
  });
}

/** The outbox table as other modules use it: always inside the caller's transaction. */
export const outboxRepository = {
  append: appendOutboxEvent,
};
