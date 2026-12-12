import type { eventPayloadSchemas, EventType } from '@orders/contracts';

export type EventPayload<T extends EventType> = ReturnType<(typeof eventPayloadSchemas)[T]['parse']>;
