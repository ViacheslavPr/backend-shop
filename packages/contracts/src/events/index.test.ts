import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  EVENT_TYPE,
  EVENT_TYPES,
  EVENT_VERSION,
  EventEnvelope,
  OrderCreatedPayload,
  OrderStatusChangedPayload,
  ProductCreatedPayload,
  ProductPriceChangedPayload,
  eventPayloadSchemas,
} from '../index.ts';
import type { EventType } from '../index.ts';
import { INT4_MAX } from '../shared/limits/index.ts';
import { issuesOf, parseOk } from '../testing/issues/index.ts';
import { ISO_TIMESTAMP } from '../testing/iso-timestamp/index.ts';

const ORDER_CREATED = {
  orderId: 10,
  userId: 3,
  totalMinor: 259_800,
  items: [
    { productId: 1, quantity: 2, unitPriceMinor: 129_900 },
    { productId: 4, quantity: 1, unitPriceMinor: 0 },
  ],
} as const;
const STATUS_CHANGED = { orderId: 10, userId: 3, fromStatus: 'CREATED', toStatus: 'CONFIRMED' } as const;
const PRICE_CHANGED = { productId: 1, oldPriceMinor: 129_900, newPriceMinor: 119_900 } as const;
const PRODUCT_CREATED = { productId: 1 } as const;

const EVENT_ID = '0b8f6b52-3c1e-4d7a-9f00-1a2b3c4d5e6f';
const OCCURRED_AT = ISO_TIMESTAMP;

function envelope(type: string, payload: unknown, version: unknown = 1): Record<string, unknown> {
  return { id: EVENT_ID, type, version, occurredAt: OCCURRED_AT, payload };
}

describe('EVENT_VERSION', () => {
  it('is 1, the version outbox writes and the worker accepts', () => {
    expect(EVENT_VERSION).toBe(1);
  });
});

describe('EVENT_TYPES', () => {
  it('EVENT_TYPE names every event type, and EVENT_TYPES lists exactly those, in that order', () => {
    expect(EVENT_TYPE).toEqual({
      orderCreated: 'order.created',
      orderStatusChanged: 'order.status_changed',
      productPriceChanged: 'product.price_changed',
      productCreated: 'product.created',
    });
    expect(EVENT_TYPES).toEqual(Object.values(EVENT_TYPE));
  });

  it('lists exactly the three event types of spec §5 and product.created (F10)', () => {
    expect(EVENT_TYPES).toEqual(['order.created', 'order.status_changed', 'product.price_changed', 'product.created']);
  });

  it('infers EventType as the union of the four literals', () => {
    expectTypeOf<EventType>().toEqualTypeOf<
      'order.created' | 'order.status_changed' | 'product.price_changed' | 'product.created'
    >();
  });
});

describe('eventPayloadSchemas', () => {
  it('has exactly one schema per event type', () => {
    expect(Object.keys(eventPayloadSchemas).toSorted()).toEqual(EVENT_TYPES.toSorted());
  });

  it.each([
    ['order.created', OrderCreatedPayload],
    ['order.status_changed', OrderStatusChangedPayload],
    ['product.price_changed', ProductPriceChangedPayload],
    ['product.created', ProductCreatedPayload],
  ] as const)('maps %s to its payload schema', (type, schema) => {
    expect(eventPayloadSchemas[type]).toBe(schema);
  });
});

describe('OrderCreatedPayload', () => {
  it('accepts a complete payload unchanged', () => {
    expect(parseOk(OrderCreatedPayload, ORDER_CREATED)).toEqual(ORDER_CREATED);
  });

  it('accepts a totalMinor above int4 max', () => {
    const totalMinor = 50 * 10_000 * INT4_MAX;

    expect(parseOk(OrderCreatedPayload, { ...ORDER_CREATED, totalMinor }).totalMinor).toBe(totalMinor);
  });

  it('reports every missing field of an empty object', () => {
    expect(issuesOf(OrderCreatedPayload, {})).toEqual([
      { code: 'invalid_type', path: ['items'] },
      { code: 'invalid_type', path: ['orderId'] },
      { code: 'invalid_type', path: ['totalMinor'] },
      { code: 'invalid_type', path: ['userId'] },
    ]);
  });

  it('rejects an item without unitPriceMinor', () => {
    const payload = { ...ORDER_CREATED, items: [{ productId: 1, quantity: 2 }] };

    expect(issuesOf(OrderCreatedPayload, payload)).toEqual([
      { code: 'invalid_type', path: ['items', 0, 'unitPriceMinor'] },
    ]);
  });

  it('rejects a float totalMinor', () => {
    expect(issuesOf(OrderCreatedPayload, { ...ORDER_CREATED, totalMinor: 0.5 })).toEqual([
      { code: 'invalid_type', path: ['totalMinor'] },
    ]);
  });
});

describe('OrderStatusChangedPayload', () => {
  it('accepts a complete payload unchanged', () => {
    expect(parseOk(OrderStatusChangedPayload, STATUS_CHANGED)).toEqual(STATUS_CHANGED);
  });

  it.each([
    ['fromStatus', 'PAID'],
    ['fromStatus', null],
    ['toStatus', 'shipped'],
  ])('rejects %s %j', (field, value) => {
    expect(issuesOf(OrderStatusChangedPayload, { ...STATUS_CHANGED, [field]: value })).toEqual([
      { code: 'invalid_value', path: [field] },
    ]);
  });
});

describe('ProductPriceChangedPayload', () => {
  it('accepts a complete payload unchanged', () => {
    expect(parseOk(ProductPriceChangedPayload, PRICE_CHANGED)).toEqual(PRICE_CHANGED);
  });

  it.each([
    ['oldPriceMinor', 0],
    ['newPriceMinor', 0],
    ['newPriceMinor', INT4_MAX],
  ])('accepts %s %d', (field, value) => {
    const payload = { ...PRICE_CHANGED, [field]: value };

    expect(parseOk(ProductPriceChangedPayload, payload)).toEqual(payload);
  });

  it.each([
    ['newPriceMinor', -1, 'too_small'],
    ['oldPriceMinor', -1, 'too_small'],
    ['newPriceMinor', INT4_MAX + 1, 'too_big'],
    ['newPriceMinor', 1.5, 'invalid_type'],
  ])('rejects %s %d', (field, value, code) => {
    expect(issuesOf(ProductPriceChangedPayload, { ...PRICE_CHANGED, [field]: value })).toEqual([
      { code, path: [field] },
    ]);
  });
});

describe('ProductCreatedPayload', () => {
  it('accepts a complete payload unchanged', () => {
    expect(parseOk(ProductCreatedPayload, PRODUCT_CREATED)).toEqual(PRODUCT_CREATED);
  });

  it('accepts a large productId (int4 max)', () => {
    expect(parseOk(ProductCreatedPayload, { productId: INT4_MAX })).toEqual({ productId: INT4_MAX });
  });

  it.each([
    ['a missing productId', {}, 'invalid_type'],
    ['a fractional productId', { productId: 1.5 }, 'invalid_type'],
    ['a string productId', { productId: '1' }, 'invalid_type'],
  ])('rejects %s', (_case, payload, code) => {
    expect(issuesOf(ProductCreatedPayload, payload)).toEqual([{ code, path: ['productId'] }]);
  });
});

describe('EventEnvelope', () => {
  it.each([
    ['order.created', ORDER_CREATED],
    ['order.status_changed', STATUS_CHANGED],
    ['product.price_changed', PRICE_CHANGED],
    ['product.created', PRODUCT_CREATED],
  ] as const)('accepts a %s envelope with its own payload unchanged', (type, payload) => {
    const input = envelope(type, payload);

    expect(parseOk(EventEnvelope, input)).toEqual(input);
  });

  it('narrows the payload type by the type discriminator', () => {
    expectTypeOf<Extract<EventEnvelope, { type: 'order.created' }>['payload']>().toEqualTypeOf<OrderCreatedPayload>();
    expectTypeOf<
      Extract<EventEnvelope, { type: 'order.status_changed' }>['payload']
    >().toEqualTypeOf<OrderStatusChangedPayload>();
    expectTypeOf<
      Extract<EventEnvelope, { type: 'product.price_changed' }>['payload']
    >().toEqualTypeOf<ProductPriceChangedPayload>();
    expectTypeOf<
      Extract<EventEnvelope, { type: 'product.created' }>['payload']
    >().toEqualTypeOf<ProductCreatedPayload>();
  });

  it('rejects an order.created envelope carrying a product.price_changed payload', () => {
    expect(issuesOf(EventEnvelope, envelope('order.created', PRICE_CHANGED))).toEqual([
      { code: 'invalid_type', path: ['payload', 'items'] },
      { code: 'invalid_type', path: ['payload', 'orderId'] },
      { code: 'invalid_type', path: ['payload', 'totalMinor'] },
      { code: 'invalid_type', path: ['payload', 'userId'] },
    ]);
  });

  it('rejects a product.price_changed envelope carrying an order.status_changed payload', () => {
    expect(issuesOf(EventEnvelope, envelope('product.price_changed', STATUS_CHANGED))).toEqual([
      { code: 'invalid_type', path: ['payload', 'newPriceMinor'] },
      { code: 'invalid_type', path: ['payload', 'oldPriceMinor'] },
      { code: 'invalid_type', path: ['payload', 'productId'] },
    ]);
  });

  it('rejects a product.created envelope carrying an order.status_changed payload', () => {
    expect(issuesOf(EventEnvelope, envelope('product.created', STATUS_CHANGED))).toEqual([
      { code: 'invalid_type', path: ['payload', 'productId'] },
    ]);
  });

  it('rejects an order.status_changed envelope carrying an order.created payload', () => {
    expect(issuesOf(EventEnvelope, envelope('order.status_changed', ORDER_CREATED))).toEqual([
      { code: 'invalid_value', path: ['payload', 'fromStatus'] },
      { code: 'invalid_value', path: ['payload', 'toStatus'] },
    ]);
  });

  it.each([['order.deleted'], ['ORDER.CREATED'], ['']])('rejects unknown type %j at the discriminator', (type) => {
    expect(issuesOf(EventEnvelope, envelope(type, ORDER_CREATED))).toEqual([{ code: 'invalid_union', path: ['type'] }]);
  });

  it.each([
    ['1 (min)', 1],
    ['2', 2],
  ])('accepts version %s', (_case, version) => {
    expect(parseOk(EventEnvelope, envelope('order.created', ORDER_CREATED, version)).version).toBe(version);
  });

  it.each([
    ['0', 0, 'too_small'],
    ['-1', -1, 'too_small'],
    ['a float', 1.5, 'invalid_type'],
    ['a string', '1', 'invalid_type'],
  ])('rejects version %s', (_case, version, code) => {
    expect(issuesOf(EventEnvelope, envelope('order.created', ORDER_CREATED, version))).toEqual([
      { code, path: ['version'] },
    ]);
  });

  it('accepts an envelope without requestId (an event written outside a request, or before the field existed)', () => {
    const input = envelope('order.created', ORDER_CREATED);

    expect(parseOk(EventEnvelope, input)).toEqual(input);
  });

  it.each([
    ['a request id', 'req-42'],
    ['the shortest one (1 character)', 'r'],
  ])('accepts and keeps %s as requestId', (_case, requestId) => {
    const input = { ...envelope('order.created', ORDER_CREATED), requestId };

    expect(parseOk(EventEnvelope, input)).toEqual(input);
  });

  it.each([
    ['id', 'not-a-uuid', 'invalid_format'],
    ['id', 42, 'invalid_type'],
    ['requestId', '', 'too_small'],
    ['requestId', null, 'invalid_type'],
    ['requestId', 42, 'invalid_type'],
    ['occurredAt', '2026-12-09', 'invalid_format'],
    ['occurredAt', new Date(OCCURRED_AT), 'invalid_type'],
  ])('rejects %s %j', (field, value, code) => {
    const input = { ...envelope('order.created', ORDER_CREATED), [field]: value };

    expect(issuesOf(EventEnvelope, input)).toEqual([{ code, path: [field] }]);
  });
});
