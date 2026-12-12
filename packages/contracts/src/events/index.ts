import { z } from 'zod';
import { Int4, IsoDateTime } from '../shared/limits/index.ts';
import { OrderItemDto } from '../orders/order/index.ts';
import { OrderStatus } from '../orders/order-status/index.ts';

/** The version every outbox event is written with and the only one the worker accepts. */
export const EVENT_VERSION = 1;

export const EVENT_TYPES = ['order.created', 'order.status_changed', 'product.price_changed', 'product.created'] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const OrderCreatedPayload = z.object({
  orderId: z.int(),
  userId: z.int(),
  totalMinor: z.int(),
  items: z.array(OrderItemDto),
});
export type OrderCreatedPayload = z.infer<typeof OrderCreatedPayload>;

export const OrderStatusChangedPayload = z.object({
  orderId: z.int(),
  userId: z.int(),
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
});
export type OrderStatusChangedPayload = z.infer<typeof OrderStatusChangedPayload>;

export const ProductPriceChangedPayload = z.object({
  productId: z.int(),
  oldPriceMinor: Int4,
  newPriceMinor: Int4,
});
export type ProductPriceChangedPayload = z.infer<typeof ProductPriceChangedPayload>;

export const ProductCreatedPayload = z.object({
  productId: z.int(),
});
export type ProductCreatedPayload = z.infer<typeof ProductCreatedPayload>;

export const eventPayloadSchemas = {
  'order.created': OrderCreatedPayload,
  'order.status_changed': OrderStatusChangedPayload,
  'product.price_changed': ProductPriceChangedPayload,
  'product.created': ProductCreatedPayload,
} satisfies Record<EventType, z.ZodType>;

const envelopeOf = <Type extends EventType>(type: Type) =>
  z.object({
    id: z.uuid(),
    type: z.literal(type),
    version: z.int().min(1),
    occurredAt: IsoDateTime,
    payload: eventPayloadSchemas[type],
  });

export const EventEnvelope = z.discriminatedUnion('type', [
  envelopeOf('order.created'),
  envelopeOf('order.status_changed'),
  envelopeOf('product.price_changed'),
  envelopeOf('product.created'),
]);
export type EventEnvelope = z.infer<typeof EventEnvelope>;
