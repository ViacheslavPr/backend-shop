import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Tx } from '@orders/core';
import { UUID_V4, rejectionOf, testPrisma, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import { REQUEST_ID_LOG_KEY, appendOutboxEvent, runWithLogContext } from '../../../../index.ts';
import { INT4_MAX } from '@orders/contracts';
import {
  OUTBOX_TRIGGER_FAILURE,
  outboxRows,
  pendingEvent,
  withFailingOutboxInsert,
  zodIssues,
} from '../../../../testing/domain-helpers/index.ts';

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const ORDER_CREATED = {
  orderId: 10,
  userId: 3,
  totalMinor: 259_800,
  items: [
    { productId: 1, quantity: 2, unitPriceMinor: 129_900 },
    { productId: 4, quantity: 1, unitPriceMinor: 0 },
  ],
};
const STATUS_CHANGED = { orderId: 10, userId: 3, fromStatus: 'CREATED', toStatus: 'CONFIRMED' } as const;
const PRICE_CHANGED = { productId: 1, oldPriceMinor: 129_900, newPriceMinor: 119_900 };
const PRODUCT_CREATED = { productId: 1 };

describe('appendOutboxEvent: valid events', () => {
  it.each([
    {
      type: 'order.created',
      payload: ORDER_CREATED,
      append: (tx: Tx) => appendOutboxEvent(tx, 'order.created', ORDER_CREATED),
    },
    {
      type: 'order.status_changed',
      payload: STATUS_CHANGED,
      append: (tx: Tx) => appendOutboxEvent(tx, 'order.status_changed', STATUS_CHANGED),
    },
    {
      type: 'product.price_changed',
      payload: PRICE_CHANGED,
      append: (tx: Tx) => appendOutboxEvent(tx, 'product.price_changed', PRICE_CHANGED),
    },
    {
      type: 'product.created',
      payload: PRODUCT_CREATED,
      append: (tx: Tx) => appendOutboxEvent(tx, 'product.created', PRODUCT_CREATED),
    },
  ])(
    'writes one pending $type row: version 1, the payload, processed_at null, attempts 0',
    async ({ type, payload, append }) => {
      // Act
      const result = await testPrisma.$transaction(async (tx) => append(tx));

      // Assert
      expect(result).toBeUndefined();
      expect(await outboxRows()).toEqual([pendingEvent(type, payload)]);
    },
  );

  it('the row gets a generated uuid and occurred_at = wall-clock time of the INSERT, not the transaction start', async () => {
    // Act: time passes inside the transaction before the append, so now() and the insert time differ
    const window = await testPrisma.$transaction(async (tx) => {
      const [start] = await tx.$queryRaw<{ txNow: Date; before: Date }[]>`
        SELECT now() AS "txNow", clock_timestamp() AS before FROM pg_sleep(0.05)`;
      await appendOutboxEvent(tx, 'product.price_changed', PRICE_CHANGED);
      const [end] = await tx.$queryRaw<{ after: Date }[]>`SELECT clock_timestamp() AS after`;
      return { txNow: start?.txNow, before: start?.before, after: end?.after };
    });

    // Assert
    const rows = await testPrisma.outboxEvent.findMany({ select: { id: true, occurredAt: true } });
    expect(rows).toEqual([{ id: expect.stringMatching(UUID_V4), occurredAt: expect.any(Date) }]);
    const occurredAt = rows[0]?.occurredAt.getTime();
    expect(window.before?.getTime()).toBeGreaterThan(window.txNow?.getTime() ?? Number.POSITIVE_INFINITY);
    expect(occurredAt).toBeGreaterThanOrEqual(window.before?.getTime() ?? Number.POSITIVE_INFINITY);
    expect(occurredAt).toBeLessThanOrEqual(window.after?.getTime() ?? Number.NEGATIVE_INFINITY);
  });

  it.each([
    { name: 'zero prices', payload: { productId: 1, oldPriceMinor: 0, newPriceMinor: 0 } },
    { name: 'int4 max prices', payload: { productId: 1, oldPriceMinor: INT4_MAX, newPriceMinor: INT4_MAX } },
  ])('accepts product.price_changed with $name (last valid boundary)', async ({ payload }) => {
    // Act
    await testPrisma.$transaction(async (tx) => appendOutboxEvent(tx, 'product.price_changed', payload));

    // Assert
    expect(await outboxRows()).toEqual([pendingEvent('product.price_changed', payload)]);
  });

  it('appends inside the caller transaction: a rollback of that transaction leaves no row', async () => {
    // Act
    const rejection = await rejectionOf(
      testPrisma.$transaction(async (tx) => {
        await appendOutboxEvent(tx, 'product.price_changed', PRICE_CHANGED);
        throw new Error('caller aborts after appending');
      }),
    );

    // Assert
    expect(rejection).toEqual(new Error('caller aborts after appending'));
    expect(await outboxRows()).toEqual([]);
  });
});

describe('appendOutboxEvent: the request that wrote the event', () => {
  it('stores the request id of the ambient log context on the row', async () => {
    // Act
    await runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-outbox-1' }, async () =>
      testPrisma.$transaction(async (tx) => appendOutboxEvent(tx, 'product.created', PRODUCT_CREATED)),
    );

    // Assert
    expect(await outboxRows()).toEqual([pendingEvent('product.created', PRODUCT_CREATED, 'req-outbox-1')]);
  });

  it('stores null outside a request, also inside a context with only an event id', async () => {
    // Act
    await testPrisma.$transaction(async (tx) => appendOutboxEvent(tx, 'product.created', PRODUCT_CREATED));
    await runWithLogContext({ eventId: 'e-1' }, async () =>
      testPrisma.$transaction(async (tx) => appendOutboxEvent(tx, 'product.price_changed', PRICE_CHANGED)),
    );

    // Assert
    expect(await outboxRows()).toEqual([
      pendingEvent('product.created', PRODUCT_CREATED, null),
      pendingEvent('product.price_changed', PRICE_CHANGED, null),
    ]);
  });

  it('two concurrent requests each store their own id', async () => {
    // Act
    await Promise.all(
      ['req-a', 'req-b'].map(async (requestId, productId) =>
        runWithLogContext({ [REQUEST_ID_LOG_KEY]: requestId }, async () =>
          testPrisma.$transaction(async (tx) => appendOutboxEvent(tx, 'product.created', { productId })),
        ),
      ),
    );

    // Assert
    const rows = await testPrisma.outboxEvent.findMany({
      select: { payload: true, requestId: true },
      orderBy: { requestId: 'asc' },
    });
    expect(rows).toEqual([
      { payload: { productId: 0 }, requestId: 'req-a' },
      { payload: { productId: 1 }, requestId: 'req-b' },
    ]);
  });
});

describe('appendOutboxEvent: invalid payloads are rejected before INSERT', () => {
  it.each([
    {
      name: 'order.created with a fractional totalMinor',
      issues: [{ code: 'invalid_type', path: ['totalMinor'] }],
      append: (tx: Tx) => appendOutboxEvent(tx, 'order.created', { ...ORDER_CREATED, totalMinor: 1.5 }),
    },
    {
      name: 'order.created with a fractional item quantity',
      issues: [{ code: 'invalid_type', path: ['items', 0, 'quantity'] }],
      append: (tx: Tx) =>
        appendOutboxEvent(tx, 'order.created', {
          ...ORDER_CREATED,
          items: [{ productId: 1, quantity: 2.5, unitPriceMinor: 5 }],
        }),
    },
    {
      name: 'order.status_changed with a fractional orderId',
      issues: [{ code: 'invalid_type', path: ['orderId'] }],
      append: (tx: Tx) => appendOutboxEvent(tx, 'order.status_changed', { ...STATUS_CHANGED, orderId: 0.5 }),
    },
    {
      name: 'product.price_changed with oldPriceMinor -1 (first invalid below 0)',
      issues: [{ code: 'too_small', path: ['oldPriceMinor'] }],
      append: (tx: Tx) => appendOutboxEvent(tx, 'product.price_changed', { ...PRICE_CHANGED, oldPriceMinor: -1 }),
    },
    {
      name: 'product.price_changed with newPriceMinor int4 max + 1',
      issues: [{ code: 'too_big', path: ['newPriceMinor'] }],
      append: (tx: Tx) =>
        appendOutboxEvent(tx, 'product.price_changed', { ...PRICE_CHANGED, newPriceMinor: INT4_MAX + 1 }),
    },
    {
      name: 'product.created with a fractional productId',
      issues: [{ code: 'invalid_type', path: ['productId'] }],
      append: (tx: Tx) => appendOutboxEvent(tx, 'product.created', { productId: 1.5 }),
    },
  ])('$name -> ZodError with the exact issue, no row written', async ({ issues, append }) => {
    // Act
    const error = await rejectionOf(testPrisma.$transaction(async (tx) => append(tx)));

    // Assert
    expect(zodIssues(error)).toEqual(issues);
    expect(await outboxRows()).toEqual([]);
  });

  it('does not reach the database: the failing-insert trigger is not hit by an invalid payload', async () => {
    await withFailingOutboxInsert(async () => {
      // Act
      const error = await rejectionOf(
        testPrisma.$transaction(async (tx) =>
          appendOutboxEvent(tx, 'product.price_changed', { ...PRICE_CHANGED, oldPriceMinor: -1 }),
        ),
      );

      // Assert: validation fails first, so the error is Zod's, not the trigger's
      expect(zodIssues(error)).toEqual([{ code: 'too_small', path: ['oldPriceMinor'] }]);
    });
    expect(await outboxRows()).toEqual([]);
  });
});

describe('appendOutboxEvent: database failure', () => {
  it('propagates the INSERT failure unchanged and writes nothing', async () => {
    await withFailingOutboxInsert(async () => {
      // Act
      const error = await rejectionOf(
        testPrisma.$transaction(async (tx) => appendOutboxEvent(tx, 'product.price_changed', PRICE_CHANGED)),
      );

      // Assert
      expect(toDbErrorInfo(error)).toEqual(OUTBOX_TRIGGER_FAILURE);
    });
    expect(await outboxRows()).toEqual([]);
  });
});
