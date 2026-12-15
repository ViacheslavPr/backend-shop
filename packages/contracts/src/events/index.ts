import { z } from 'zod';
import { Int4, IsoDateTime } from '../shared/limits/index.ts';
import { OrderItemDto } from '../orders/order/index.ts';
import { OrderStatus } from '../orders/order-status/index.ts';

/** The version every outbox event is written with and the only one the worker accepts. */
export const EVENT_VERSION = 1;

/** Every outbox event type by name: code writes `EVENT_TYPE.orderCreated`, never the string. */
export const EVENT_TYPE = {
  orderCreated: 'order.created',
  orderStatusChanged: 'order.status_changed',
  productPriceChanged: 'product.price_changed',
  productCreated: 'product.created',
} as const;

export const EVENT_TYPES = [
  EVENT_TYPE.orderCreated,
  EVENT_TYPE.orderStatusChanged,
  EVENT_TYPE.productPriceChanged,
  EVENT_TYPE.productCreated,
] as const;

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
  [EVENT_TYPE.orderCreated]: OrderCreatedPayload,
  [EVENT_TYPE.orderStatusChanged]: OrderStatusChangedPayload,
  [EVENT_TYPE.productPriceChanged]: ProductPriceChangedPayload,
  [EVENT_TYPE.productCreated]: ProductCreatedPayload,
} satisfies Record<EventType, z.ZodType>;

const envelopeOf = <Type extends EventType>(type: Type) =>
  z.object({
    id: z.uuid(),
    type: z.literal(type),
    version: z.int().min(1),
    occurredAt: IsoDateTime,
    payload: eventPayloadSchemas[type],
    // Optional metadata: the x-request-id of the HTTP request that wrote the event, for log correlation. Absent for an
    // event written outside a request and for every event stored before the field existed.
    requestId: z.string().min(1).optional(),
  });

export const EventEnvelope = z.discriminatedUnion('type', [
  envelopeOf(EVENT_TYPE.orderCreated),
  envelopeOf(EVENT_TYPE.orderStatusChanged),
  envelopeOf(EVENT_TYPE.productPriceChanged),
  envelopeOf(EVENT_TYPE.productCreated),
]);
export type EventEnvelope = z.infer<typeof EventEnvelope>;
