import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { OrderStatus } from '@orders/contracts';
import { rejectionOf, testPrisma, truncateAll } from '@orders/core/testing';
import { getOrderStatusHistory, getOrderStatusHistoryById } from '../../../../../index.ts';
import { INT4_MAX } from '@orders/contracts';
import { seedProducts } from '../../../../../testing/domain-helpers/index.ts';
import { ORDER_CREATED_AT_ISO, expectOrderNotFound, insertOrder } from '../../../../../testing/order-helpers/index.ts';
import { ANNA, BORIS, insertUser } from '../../../../../testing/users/index.ts';

// Status history reads (services/order-status/): owner-checked and back-office.
const deps = { prisma: testPrisma };

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 199_000 } as const;

let anna = 0;
let boris = 0;

beforeEach(async () => {
  await truncateAll();
  await seedProducts([KEYBOARD, MOUSE]);
  anna = await insertUser(ANNA.email, ANNA.name);
  boris = await insertUser(BORIS.email, 'Boris');
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const ONE_KEYBOARD = [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }] as const;

let keySequence = 0;

/** Inserts a one-keyboard order of `userId` at `createdAt` (ISO) with a fresh idempotency key; returns its id. */
async function insertKeyboardOrder(userId: number, createdAt: string, status?: OrderStatus): Promise<number> {
  keySequence += 1;
  return insertOrder({
    userId,
    idempotencyKey: `fixture-${String(keySequence)}`,
    createdAt: new Date(createdAt),
    items: ONE_KEYBOARD,
    status,
  });
}

describe('getOrderStatusHistory', () => {
  it('returns entries sorted by (changed_at, id), only of this order', async () => {
    // Arrange: order fixture writes null → CREATED at T0; then rows inserted out of time order, two sharing T2
    const orderId = await insertKeyboardOrder(anna, ORDER_CREATED_AT_ISO, 'SHIPPED');
    const otherOrder = await insertKeyboardOrder(anna, '2026-12-01T09:00:00.000Z');
    await testPrisma.orderStatusHistory.createMany({
      data: [
        { orderId, fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
        { orderId, fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
        {
          orderId: otherOrder,
          fromStatus: 'CREATED',
          toStatus: 'CONFIRMED',
          changedAt: new Date('2026-12-01T12:00:00.000Z'),
        },
        { orderId, fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      ],
    });

    // Act
    const history = await getOrderStatusHistory(deps, { userId: anna, orderId });

    // Assert: the two 2026-12-02T09:00 rows keep id (insertion) order
    expect(history).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date(ORDER_CREATED_AT_ISO) },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
      { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      { fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
    ]);
  });

  it("another user's order and a non-existent order fail identically with NotFoundError('order')", async () => {
    // Arrange
    const borissOrder = await insertKeyboardOrder(boris, ORDER_CREATED_AT_ISO);

    // Act
    const foreign = await rejectionOf(getOrderStatusHistory(deps, { userId: anna, orderId: borissOrder }));
    const missing = await rejectionOf(getOrderStatusHistory(deps, { userId: anna, orderId: borissOrder + 1 }));

    // Assert
    expectOrderNotFound(foreign);
    expectOrderNotFound(missing);
    expect(Object.entries(foreign ?? {})).toEqual(Object.entries(missing ?? {}));
    expect(await getOrderStatusHistory(deps, { userId: boris, orderId: borissOrder })).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date(ORDER_CREATED_AT_ISO) },
    ]);
  });
});

describe('getOrderStatusHistoryById', () => {
  it('returns entries sorted by (changed_at, id), only of this order, whoever owns it', async () => {
    const orderId = await insertOrder({
      userId: boris,
      idempotencyKey: 'b',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      status: 'SHIPPED',
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });
    const annasOrder = await insertOrder({
      userId: anna,
      idempotencyKey: 'a',
      createdAt: new Date('2026-12-01T09:00:00.000Z'),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });
    await testPrisma.orderStatusHistory.createMany({
      data: [
        { orderId, fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
        { orderId, fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
        {
          orderId: annasOrder,
          fromStatus: 'CREATED',
          toStatus: 'CONFIRMED',
          changedAt: new Date('2026-12-01T13:00:00.000Z'),
        },
        { orderId, fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      ],
    });

    const history = await getOrderStatusHistoryById(deps, { orderId });
    const annas = await getOrderStatusHistoryById(deps, { orderId: annasOrder });

    expect(history).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date(ORDER_CREATED_AT_ISO) },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
      { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      { fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
    ]);
    expect(annas).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date('2026-12-01T09:00:00.000Z') },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T13:00:00.000Z') },
    ]);
  });

  it.each([
    { name: 'the id right after the last order', offset: 1 },
    { name: 'int4 max', offset: null },
  ])("a missing order ($name) fails with NotFoundError('order')", async ({ offset }) => {
    const existing = await insertOrder({
      userId: anna,
      idempotencyKey: 'a',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });

    const error = await rejectionOf(
      getOrderStatusHistoryById(deps, { orderId: offset === null ? INT4_MAX : existing + offset }),
    );

    expectOrderNotFound(error);
  });
});
