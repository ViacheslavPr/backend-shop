import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { captureRejection, testPrisma, truncateAll } from '@orders/core/testing';
import { DomainError, getOrderById, getOrderStatusHistoryById, type Order, type StatusHistoryEntry } from '../../../../index.ts';
import { INT4_MAX, seedProducts } from '../../../../testing/domain-helpers.ts';
import { expectOrderNotFound, insertOrder, insertUser } from '../../../../testing/order-helpers.ts';

const deps = { prisma: testPrisma };

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 199_000 } as const;

let anna = 0;
let boris = 0;

beforeEach(async () => {
  await truncateAll();
  await seedProducts([KEYBOARD, MOUSE]);
  anna = await insertUser('anna@example.com', 'Anna');
  boris = await insertUser('boris@example.com', 'Boris');
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('getOrderById', () => {
  it('has the same result type as getOrder', () => {
    expectTypeOf<Awaited<ReturnType<typeof getOrderById>>>().toEqualTypeOf<Order>();
    expectTypeOf<Awaited<ReturnType<typeof getOrderStatusHistoryById>>>().toEqualTypeOf<readonly StatusHistoryEntry[]>();
  });

  it("returns any user's order in full, with items sorted by productId and snapshot prices", async () => {
    const annasId = await insertOrder({
      userId: anna,
      idempotencyKey: 'a',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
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
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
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
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [{ productId: KEYBOARD.id, quantity: 441_650_591, unitPriceMinor: 20_394_401 }],
    });

    const order = await getOrderById(deps, { orderId });

    expect(order.totalMinor).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('a total of Number.MAX_SAFE_INTEGER + 1 is a RangeError naming totalMinor, not a DomainError', async () => {
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [
        { productId: KEYBOARD.id, quantity: 441_650_591, unitPriceMinor: 20_394_401 },
        { productId: MOUSE.id, quantity: 1, unitPriceMinor: 1 },
      ],
    });

    const error = await captureRejection(getOrderById(deps, { orderId }));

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
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });

    const error = await captureRejection(getOrderById(deps, { orderId: offset === null ? INT4_MAX : existing + offset }));

    expectOrderNotFound(error);
  });
});

describe('getOrderStatusHistoryById', () => {
  it('returns entries sorted by (changed_at, id), only of this order, whoever owns it', async () => {
    const orderId = await insertOrder({
      userId: boris,
      idempotencyKey: 'b',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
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
        { orderId: annasOrder, fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T13:00:00.000Z') },
        { orderId, fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      ],
    });

    const history = await getOrderStatusHistoryById(deps, { orderId });
    const annas = await getOrderStatusHistoryById(deps, { orderId: annasOrder });

    expect(history).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date('2026-12-01T10:00:00.000Z') },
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
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });

    const error = await captureRejection(getOrderStatusHistoryById(deps, { orderId: offset === null ? INT4_MAX : existing + offset }));

    expectOrderNotFound(error);
  });
});
