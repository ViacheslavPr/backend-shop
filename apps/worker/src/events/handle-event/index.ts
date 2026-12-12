import { invalidateProductListOrThrow, invalidateProductOrThrow } from '@orders/core';
import { EVENT_TYPE } from '@orders/contracts';
import type { EventEnvelope, EventType } from '@orders/contracts';
import type { EventByType, Handlers, WorkerDeps } from '../../types.ts';

/** What the notification handlers log; a real notifier would send these instead. */
export const NOTIFICATION_MESSAGE = {
  orderCreated: 'notification: order created',
  orderStatusChanged: 'notification: order status changed',
} as const;

// Handlers read no DB and write only logs/Redis, so at-least-once redelivery is safe.
// Notification logs carry ids and numbers only: no email, name or other PII.
const handlers = {
  [EVENT_TYPE.productPriceChanged]: async ({ redis }, event) => {
    await invalidateProductOrThrow(redis, event.payload.productId);
  },
  // A new product changes only the list: a missing product is never cached, so there is no product key to drop.
  [EVENT_TYPE.productCreated]: async ({ redis }) => {
    await invalidateProductListOrThrow(redis);
  },
  [EVENT_TYPE.orderCreated]: async ({ logger }, event) => {
    const { orderId, userId, totalMinor, items } = event.payload;
    logger.info(
      { notification: event.type, eventId: event.id, orderId, userId, totalMinor, itemCount: items.length },
      NOTIFICATION_MESSAGE.orderCreated,
    );
  },
  [EVENT_TYPE.orderStatusChanged]: async ({ logger }, event) => {
    const { orderId, userId, fromStatus, toStatus } = event.payload;
    logger.info(
      { notification: event.type, eventId: event.id, orderId, userId, fromStatus, toStatus },
      NOTIFICATION_MESSAGE.orderStatusChanged,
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
