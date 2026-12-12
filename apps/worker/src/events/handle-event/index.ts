import { invalidateProductListOrThrow, invalidateProductOrThrow } from '@orders/core';
import type { EventEnvelope, EventType } from '@orders/contracts';
import type { EventByType, Handlers, WorkerDeps } from '../../types.ts';

// Handlers read no DB and write only logs/Redis, so at-least-once redelivery is safe.
// Notification logs carry ids and numbers only: no email, name or other PII.
const handlers = {
  'product.price_changed': async ({ redis }, event) => {
    await invalidateProductOrThrow(redis, event.payload.productId);
  },
  // A new product changes only the list: a missing product is never cached, so there is no product key to drop.
  'product.created': async ({ redis }) => {
    await invalidateProductListOrThrow(redis);
  },
  'order.created': async ({ logger }, event) => {
    const { orderId, userId, totalMinor, items } = event.payload;
    logger.info(
      { notification: event.type, eventId: event.id, orderId, userId, totalMinor, itemCount: items.length },
      'notification: order created',
    );
  },
  'order.status_changed': async ({ logger }, event) => {
    const { orderId, userId, fromStatus, toStatus } = event.payload;
    logger.info(
      { notification: event.type, eventId: event.id, orderId, userId, fromStatus, toStatus },
      'notification: order status changed',
    );
  },
} satisfies Handlers;

function run<Type extends EventType>(deps: WorkerDeps, type: Type, event: EventByType[Type]): Promise<void> {
  const handler: Handlers[Type] = handlers[type];
  return handler(deps, event);
}

export function handleEvent(deps: WorkerDeps, event: EventEnvelope): Promise<void> {
  return run(deps, event.type, event);
}
