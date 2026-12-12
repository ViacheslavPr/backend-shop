// Public API of the outbox module; other modules import only this file.
import { outboxRepository } from './repositories/outbox.repository.ts';

export { outboxRepository };
/** Kept for the public `@orders/core` API; the same function as `outboxRepository.append`. */
export const appendOutboxEvent = outboxRepository.append;
export type { EventPayload } from './types.ts';
