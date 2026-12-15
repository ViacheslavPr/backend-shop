import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { rejectionOf, testPrisma, truncateAll } from '@orders/core/testing';
import { DomainError, getOrderById } from '../../../../../index.ts';
import type { getOrderStatusHistoryById, Order, StatusHistoryEntry } from '../../../../../index.ts';
import { INT4_MAX } from '@orders/contracts';
import { seedProducts } from '../../../../../testing/domain-helpers/index.ts';
import { ANNA, BORIS, insertUser } from '../../../../../testing/users/index.ts';
import {
  ORDER_CREATED_AT_ISO,
  expectOrderNotFound,
  insertOrder,
  seedSafeIntegerBoundaryItems,
} from '../../../../../testing/order-helpers/index.ts';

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

describe('getOrderById', () => {
  it('has the same result type as getOrder', () => {
    expectTypeOf<Awaited<ReturnType<typeof getOrderById>>>().toEqualTypeOf<Order>();
    expectTypeOf<Awaited<ReturnType<typeof getOrderStatusHistoryById>>>().toEqualTypeOf<
      readonly StatusHistoryEntry[]
    >();
  });

  it("returns any user's order in full, with items sorted by productId and snapshot prices", async () => {
    const annasId = await insertOrder({
      userId: anna,
      idempotencyKey: 'a',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });
    const borissId = await insertOrder({
      userId: boris,
      idempotencyKey: 'b',
      createdAt: new Date('2026-12-02T10:00:00.000Z'),
      status: 'SHIPPED',
      items: [
        { productId: MOUSE.id, quantity: 3, unitPriceMinor: 150_000 },
        { productId: KEYBOARD.id, quantity: 2, unitPriceMinor: 499_000 },
      ],
    });

    const annas = await getOrderById(deps, { orderId: annasId });
    const borises = await getOrderById(deps, { orderId: borissId });

    expect(annas).toEqual({
      id: annasId,
      userId: anna,
      status: 'CREATED',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
      totalMinor: 499_000,
    });
    expect(borises).toEqual({
      id: borissId,
      userId: boris,
      status: 'SHIPPED',
      createdAt: new Date('2026-12-02T10:00:00.000Z'),
      items: [
        { productId: KEYBOARD.id, quantity: 2, unitPriceMinor: 499_000 },
        { productId: MOUSE.id, quantity: 3, unitPriceMinor: 150_000 },
      ],
      totalMinor: 1_448_000,
    });
  });

  it('a total of exactly Number.MAX_SAFE_INTEGER is returned as a number', async () => {
    // Lines each within MAX_ORDER_QUANTITY, summing to Number.MAX_SAFE_INTEGER (see seedSafeIntegerBoundaryItems)
    const items = await seedSafeIntegerBoundaryItems(MOUSE.id + 1, 0);
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      items,
    });

    const order = await getOrderById(deps, { orderId });

    expect(order.totalMinor).toBe(Number.MAX_SAFE_INTEGER);
    expect(order.items).toEqual(items);
  });

  it('a total of Number.MAX_SAFE_INTEGER + 1 is a RangeError naming totalMinor, not a DomainError', async () => {
    const items = await seedSafeIntegerBoundaryItems(MOUSE.id + 1, 1);
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      items,
    });

    const error = await rejectionOf(getOrderById(deps, { orderId }));

    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(DomainError);
    expect(error).toMatchObject({ message: expect.stringContaining('totalMinor') });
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

    const error = await rejectionOf(getOrderById(deps, { orderId: offset === null ? INT4_MAX : existing + offset }));

    expectOrderNotFound(error);
  });
});
