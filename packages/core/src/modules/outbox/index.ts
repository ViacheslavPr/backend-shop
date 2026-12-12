// Public API of the outbox module; other modules import only this file.
export { appendOutboxEvent, outboxRepository } from './repositories/outbox.repository.ts';
export type { EventPayload } from './types.ts';
