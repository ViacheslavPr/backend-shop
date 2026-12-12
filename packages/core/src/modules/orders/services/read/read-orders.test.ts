import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { OrderStatus } from '@orders/contracts';
import { seed } from '@orders/core';
import { captureRejection, testPrisma, truncateAll } from '@orders/core/testing';
import {
  DomainError,
  InvalidCursorError,
  encodeCursor,
  getOrder,
  getOrderStatusHistory,
  listOrdersByStatus,
  listUserOrders,
  type Order,
  type Page,
  type StatusHistoryEntry,
} from '../../../../index.ts';
import { INT4_MAX, seedProducts } from '../../../../testing/domain-helpers.ts';
import {
  dbState,
  expectOrderNotFound,
  insertOrder,
  insertUser,
  setCreatedAtExactly,
} from '../../../../testing/order-helpers.ts';

const deps = { prisma: testPrisma };

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 199_000 } as const;

let anna = 0;
let boris = 0;

async function arrangeUsersAndProducts(): Promise<void> {
  await seedProducts([KEYBOARD, MOUSE]);
  anna = await insertUser('anna@example.com', 'Anna');
  boris = await insertUser('boris@example.com', 'Boris');
}

const ONE_KEYBOARD = [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }] as const;

/** The Order a fixture with ONE_KEYBOARD and the given id/user/time/status must read back as. */
function keyboardOrder(id: number, userId: number, createdAt: string, status: OrderStatus = 'CREATED'): Order {
  return { id, userId, status, createdAt: new Date(createdAt), items: [...ONE_KEYBOARD], totalMinor: 499_000 };
}

let keySequence = 0;

/** Inserts a one-keyboard order of `userId` at `createdAt` (ISO) with a fresh idempotency key; returns its id. */
async function insertKeyboardOrder(userId: number, createdAt: string, status?: OrderStatus): Promise<number> {
  keySequence += 1;
  return insertOrder({ userId, idempotencyKey: `fixture-${String(keySequence)}`, createdAt: new Date(createdAt), items: ONE_KEYBOARD, status });
}

type CursorPart = { readonly cursor?: string };

/** Follows nextCursor from the first page (no cursor) to the last; returns every page (at most 20). */
async function allPages(read: (cursorPart: CursorPart) => Promise<Page<Order>>): Promise<Page<Order>[]> {
  const pages = [await read({})];
  let cursor = pages[0]?.nextCursor ?? null;
  while (cursor !== null && pages.length < 20) {
    const page = await read({ cursor });
    pages.push(page);
    cursor = page.nextCursor;
  }
  return pages;
}

function pageIds(pages: readonly Page<Order>[]): number[][] {
  return pages.map((page) => page.items.map(({ id }) => id));
}

function craftCursor(json: string): string {
  return Buffer.from(json, 'utf8').toString('base64url');
}

const INVALID_CURSORS = [
  { label: '"@@@"', cursor: '@@@' },
  { label: 'valid base64url of non-JSON', cursor: craftCursor('not json') },
  { label: 'id = 2147483648', cursor: craftCursor('{"createdAt":"2026-12-01T10:00:00.000Z","id":2147483648}') },
] as const;

function expectInvalidCursor(error: unknown): void {
  expect(error).toBeInstanceOf(InvalidCursorError);
  expect(error).toMatchObject({ code: 'INVALID_CURSOR', message: 'Pagination cursor is invalid' });
}

describe('read types', () => {
  it('StatusHistoryEntry has nullable fromStatus, toStatus and changedAt (Date); Page has items and nullable nextCursor', () => {
    expectTypeOf<keyof StatusHistoryEntry>().toEqualTypeOf<'fromStatus' | 'toStatus' | 'changedAt'>();
    expectTypeOf<StatusHistoryEntry['fromStatus']>().toEqualTypeOf<OrderStatus | null>();
    expectTypeOf<StatusHistoryEntry['toStatus']>().toEqualTypeOf<OrderStatus>();
    expectTypeOf<StatusHistoryEntry['changedAt']>().toEqualTypeOf<Date>();
    expectTypeOf<keyof Page<Order>>().toEqualTypeOf<'items' | 'nextCursor'>();
    expectTypeOf<Page<Order>['items']>().toEqualTypeOf<readonly Order[]>();
    expectTypeOf<Page<Order>['nextCursor']>().toEqualTypeOf<string | null>();
    expectTypeOf<Awaited<ReturnType<typeof listUserOrders>>>().toEqualTypeOf<Page<Order>>();
    expectTypeOf<Awaited<ReturnType<typeof listOrdersByStatus>>>().toEqualTypeOf<Page<Order>>();
    expectTypeOf<Awaited<ReturnType<typeof getOrderStatusHistory>>>().toEqualTypeOf<readonly StatusHistoryEntry[]>();
  });
});

describe('getOrder', () => {
  beforeEach(arrangeUsersAndProducts);

  it('returns the own order with items sorted by productId and the exact total', async () => {
    // Arrange: items inserted in reverse productId order
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [
        { productId: MOUSE.id, quantity: 3, unitPriceMinor: 150_000 },
        { productId: KEYBOARD.id, quantity: 2, unitPriceMinor: 499_000 },
      ],
    });

    // Act
    const order = await getOrder(deps, { userId: anna, orderId });

    // Assert: snapshot prices (150000), not current product prices (199000)
    expect(order).toEqual({
      id: orderId,
      userId: anna,
      status: 'CREATED',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [
        { productId: KEYBOARD.id, quantity: 2, unitPriceMinor: 499_000 },
        { productId: MOUSE.id, quantity: 3, unitPriceMinor: 150_000 },
      ],
      totalMinor: 1_448_000,
    });
  });

  it('returns the current status', async () => {
    // Arrange
    const orderId = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z', 'SHIPPED');

    // Act
    const order = await getOrder(deps, { userId: anna, orderId });

    // Assert
    expect(order).toEqual(keyboardOrder(orderId, anna, '2026-12-01T10:00:00.000Z', 'SHIPPED'));
  });

  it("another user's order and a non-existent order fail identically with NotFoundError('order')", async () => {
    // Arrange
    const borissOrder = await insertKeyboardOrder(boris, '2026-12-01T10:00:00.000Z');

    // Act
    const foreign = await captureRejection(getOrder(deps, { userId: anna, orderId: borissOrder }));
    const missing = await captureRejection(getOrder(deps, { userId: anna, orderId: borissOrder + 1 }));

    // Assert: nothing distinguishes "exists but not yours" from "does not exist"
    expectOrderNotFound(foreign);
    expectOrderNotFound(missing);
    expect(Object.entries(foreign ?? {})).toEqual(Object.entries(missing ?? {}));
    expect(await getOrder(deps, { userId: boris, orderId: borissOrder })).toEqual(
      keyboardOrder(borissOrder, boris, '2026-12-01T10:00:00.000Z'),
    );
  });

  it('a total of exactly Number.MAX_SAFE_INTEGER is returned as a number', async () => {
    // Arrange: 441650591 × 20394401 = 9007199254740991 = 2^53 − 1 (both factors fit int4)
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [{ productId: KEYBOARD.id, quantity: 441_650_591, unitPriceMinor: 20_394_401 }],
    });

    // Act
    const order = await getOrder(deps, { userId: anna, orderId });

    // Assert
    expect(order.totalMinor).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('a total of Number.MAX_SAFE_INTEGER + 1 is an error, not a silently rounded number', async () => {
    // Arrange: 2^53 − 1 plus one more minor unit
    const orderId = await insertOrder({
      userId: anna,
      idempotencyKey: 'k',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      items: [
        { productId: KEYBOARD.id, quantity: 441_650_591, unitPriceMinor: 20_394_401 },
        { productId: MOUSE.id, quantity: 1, unitPriceMinor: 1 },
      ],
    });

    // Act
    const error = await captureRejection(getOrder(deps, { userId: anna, orderId }));

    // Assert: a programming/data error (RangeError naming totalMinor), not a business DomainError
    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(DomainError);
    expect(error).toMatchObject({ message: expect.stringContaining('totalMinor') });
  });
});

describe('getOrderStatusHistory', () => {
  beforeEach(arrangeUsersAndProducts);

  it('returns entries sorted by (changed_at, id), only of this order', async () => {
    // Arrange: order fixture writes null → CREATED at T0; then rows inserted out of time order, two sharing T2
    const orderId = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z', 'SHIPPED');
    const otherOrder = await insertKeyboardOrder(anna, '2026-12-01T09:00:00.000Z');
    await testPrisma.orderStatusHistory.createMany({
      data: [
        { orderId, fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
        { orderId, fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
        { orderId: otherOrder, fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
        { orderId, fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      ],
    });

    // Act
    const history = await getOrderStatusHistory(deps, { userId: anna, orderId });

    // Assert: the two 2026-12-02T09:00 rows keep id (insertion) order
    expect(history).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date('2026-12-01T10:00:00.000Z') },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
      { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
      { fromStatus: 'SHIPPED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-02T09:00:00.000Z') },
    ]);
  });

  it("another user's order and a non-existent order fail identically with NotFoundError('order')", async () => {
    // Arrange
    const borissOrder = await insertKeyboardOrder(boris, '2026-12-01T10:00:00.000Z');

    // Act
    const foreign = await captureRejection(getOrderStatusHistory(deps, { userId: anna, orderId: borissOrder }));
    const missing = await captureRejection(getOrderStatusHistory(deps, { userId: anna, orderId: borissOrder + 1 }));

    // Assert
    expectOrderNotFound(foreign);
    expectOrderNotFound(missing);
    expect(Object.entries(foreign ?? {})).toEqual(Object.entries(missing ?? {}));
    expect(await getOrderStatusHistory(deps, { userId: boris, orderId: borissOrder })).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: new Date('2026-12-01T10:00:00.000Z') },
    ]);
  });
});

describe('listUserOrders', () => {
  beforeEach(arrangeUsersAndProducts);

  it('a user without orders gets an empty page with nextCursor null', async () => {
    // Arrange: only someone else has orders
    await insertKeyboardOrder(boris, '2026-12-01T10:00:00.000Z');

    // Act
    const page = await listUserOrders(deps, { userId: anna, limit: 20 });

    // Assert
    expect(page).toEqual({ items: [], nextCursor: null });
  });

  it('3 orders by 2: first page has the 2 newest and a cursor at its last item; second page has the last one and nextCursor null', async () => {
    // Arrange: created_at order is the reverse of id order, plus a foreign order in between
    const newest = await insertKeyboardOrder(anna, '2026-12-03T10:00:00.000Z');
    const middle = await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z');
    await insertKeyboardOrder(boris, '2026-12-02T12:00:00.000Z');
    const oldest = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');

    // Act
    const first = await listUserOrders(deps, { userId: anna, limit: 2 });
    const second = await listUserOrders(deps, { userId: anna, limit: 2, cursor: first.nextCursor ?? 'missing-cursor' });

    // Assert
    expect(first).toEqual({
      items: [keyboardOrder(newest, anna, '2026-12-03T10:00:00.000Z'), keyboardOrder(middle, anna, '2026-12-02T10:00:00.000Z')],
      nextCursor: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
    });
    expect(second).toEqual({ items: [keyboardOrder(oldest, anna, '2026-12-01T10:00:00.000Z')], nextCursor: null });
  });

  it('orders by created_at DESC first, not by id', async () => {
    // Arrange: ids ascend while created_at goes old → new → oldest
    const a = await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z');
    const b = await insertKeyboardOrder(anna, '2026-12-03T10:00:00.000Z');
    const c = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');

    // Act
    const page = await listUserOrders(deps, { userId: anna, limit: 20 });

    // Assert
    expect(page.items.map(({ id }) => id)).toEqual([b, a, c]);
  });

  it.each([
    { label: 'exactly limit orders left → nextCursor null (no empty trailing page)', count: 2, limit: 2, expected: [[2, 1]] },
    { label: 'limit + 1 orders → two pages', count: 3, limit: 2, expected: [[3, 2], [1]] },
    { label: 'limit 1 → one order per page', count: 3, limit: 1, expected: [[3], [2], [1]] },
    { label: 'limit 100 (max) > count → one page', count: 3, limit: 100, expected: [[3, 2, 1]] },
  ])('page boundaries: $label', async ({ count, limit, expected }) => {
    // Arrange: ids 1..count, each newer than the previous
    for (let day = 1; day <= count; day += 1) {
      await insertKeyboardOrder(anna, `2026-12-0${String(day)}T10:00:00.000Z`);
    }

    // Act
    const pages = await allPages(async (cursorPart) => listUserOrders(deps, { userId: anna, limit, ...cursorPart }));

    // Assert
    expect(pageIds(pages)).toEqual(expected);
    expect(pages.at(-1)?.nextCursor).toBeNull();
  });

  it('equal created_at: tie broken by id DESC, across page boundaries, without gaps or duplicates', async () => {
    // Arrange: A newest; B, C, D share one created_at; E oldest
    const a = await insertKeyboardOrder(anna, '2026-12-03T10:00:00.000Z');
    const b = await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z');
    const c = await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z');
    const d = await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z');
    const e = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');

    // Act
    const pages = await allPages(async (cursorPart) => listUserOrders(deps, { userId: anna, limit: 2, ...cursorPart }),
    );

    // Assert
    expect(pageIds(pages)).toEqual([[a, d], [c, b], [e]]);
  });

  it('5 orders with one identical created_at, limit 2 → pages by id DESC', async () => {
    // Arrange
    for (let index = 0; index < 5; index += 1) {
      await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');
    }

    // Act
    const pages = await allPages(async (cursorPart) => listUserOrders(deps, { userId: anna, limit: 2, ...cursorPart }),
    );

    // Assert
    expect(pageIds(pages)).toEqual([[5, 4], [3, 2], [1]]);
  });

  it('created_at differing only in microseconds (inside one millisecond) → no order is skipped or repeated', async () => {
    // Arrange: JS Date (and so the cursor) holds milliseconds; PostgreSQL holds microseconds
    const older = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.123Z');
    const newer = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.123Z');
    await setCreatedAtExactly(older, '2026-12-01 10:00:00.123400+00');
    await setCreatedAtExactly(newer, '2026-12-01 10:00:00.123456+00');

    // Act
    const pages = await allPages(async (cursorPart) => listUserOrders(deps, { userId: anna, limit: 1, ...cursorPart }),
    );

    // Assert
    expect(pageIds(pages)).toEqual([[newer], [older]]);
  });

  it('a cursor position is compared at microsecond precision', async () => {
    // Arrange: same millisecond, different microseconds; the cursor sits at the newer row's time with a smaller id
    const older = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.123Z');
    const newer = await insertKeyboardOrder(anna, '2026-12-01T10:00:00.123Z');
    await setCreatedAtExactly(older, '2026-12-01 10:00:00.123400+00');
    await setCreatedAtExactly(newer, '2026-12-01 10:00:00.123456+00');

    // Act: (…123456, id older) is after `newer` (same time, smaller id) and before `older` (earlier time)
    const page = await listUserOrders(deps, {
      userId: anna,
      limit: 20,
      cursor: encodeCursor({ createdAt: '2026-12-01T10:00:00.123456Z', id: older }),
    });

    // Assert
    expect(page.items.map(({ id }) => id)).toEqual([older]);
    expect(page.nextCursor).toBeNull();
  });

  it('a cursor is only a position: one taken from another user\'s list never yields that user\'s orders', async () => {
    // Arrange
    const borisNewest = await insertKeyboardOrder(boris, '2026-12-05T10:00:00.000Z');
    await insertKeyboardOrder(boris, '2026-12-04T10:00:00.000Z');
    await insertKeyboardOrder(anna, '2026-12-06T10:00:00.000Z');
    const annaOld = await insertKeyboardOrder(anna, '2026-12-03T10:00:00.000Z');
    const borissFirst = await listUserOrders(deps, { userId: boris, limit: 1 });
    expect(borissFirst.items.map(({ id }) => id)).toEqual([borisNewest]);

    // Act
    const page = await listUserOrders(deps, { userId: anna, limit: 20, cursor: borissFirst.nextCursor ?? 'missing-cursor' });

    // Assert: anna's orders older than boris's newest, nothing of boris
    expect(page).toEqual({ items: [keyboardOrder(annaOld, anna, '2026-12-03T10:00:00.000Z')], nextCursor: null });
  });

  it.each([
    { label: 'a position after everything (far future, int4 max id) → all orders', at: '2999-01-01T00:00:00.000000Z', id: INT4_MAX, expected: [2, 1] },
    { label: 'a position before everything (epoch, id 1) → empty last page', at: '1970-01-01T00:00:00.000000Z', id: 1, expected: [] },
  ])('a valid cursor not pointing at an existing order: $label', async ({ at, id, expected }) => {
    // Arrange
    await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');
    await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z');

    // Act
    const page = await listUserOrders(deps, { userId: anna, limit: 20, cursor: encodeCursor({ createdAt: at, id }) });

    // Assert
    expect(page.items.map(({ id: orderId }) => orderId)).toEqual(expected);
    expect(page.nextCursor).toBeNull();
  });

  it('a forged cursor at year 0000 → InvalidCursorError (not a raw PostgreSQL error), nothing changes', async () => {
    // Arrange
    await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');
    const before = await dbState();

    // Act: inside the async call, so it does not matter whether encodeCursor or decodeCursor refuses the position
    const error = await captureRejection(
      (async () =>
        listUserOrders(deps, {
          userId: anna,
          limit: 20,
          cursor: encodeCursor({ createdAt: '0000-01-01T00:00:00.000000Z', id: 1 }),
        }))(),
    );

    // Assert
    expectInvalidCursor(error);
    expect(await dbState()).toEqual(before);
  });

  it.each(INVALID_CURSORS)('a tampered cursor ($label) → InvalidCursorError', async ({ cursor }) => {
    // Arrange
    await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z');

    // Act
    const error = await captureRejection(listUserOrders(deps, { userId: anna, limit: 20, cursor }));

    // Assert
    expectInvalidCursor(error);
  });
});

describe('listOrdersByStatus', () => {
  it.each([
    {
      status: 'CONFIRMED',
      expected: {
        id: 3,
        userId: 2,
        status: 'CONFIRMED',
        createdAt: new Date('2026-12-03T11:00:00.000Z'),
        items: [
          { productId: 2, quantity: 1, unitPriceMinor: 199_000 },
          { productId: 3, quantity: 2, unitPriceMinor: 2_499_000 },
        ],
        totalMinor: 5_197_000,
      },
    },
    {
      status: 'CREATED',
      expected: {
        id: 2,
        userId: 1,
        status: 'CREATED',
        createdAt: new Date('2026-12-05T15:00:00.000Z'),
        items: [{ productId: 3, quantity: 1, unitPriceMinor: 2_499_000 }],
        totalMinor: 2_499_000,
      },
    },
    {
      status: 'SHIPPED',
      expected: {
        id: 1,
        userId: 1,
        status: 'SHIPPED',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        items: [
          { productId: 1, quantity: 1, unitPriceMinor: 499_000 },
          { productId: 2, quantity: 2, unitPriceMinor: 199_000 },
        ],
        totalMinor: 897_000,
      },
    },
  ] as const satisfies readonly { status: OrderStatus; expected: Order }[])(
    'on the seed, $status → only its one seeded order',
    async ({ status, expected }) => {
      // Arrange
      await seed(testPrisma);

      // Act
      const page = await listOrdersByStatus(deps, { status, limit: 20 });

      // Assert
      expect(page).toEqual({ items: [expected], nextCursor: null });
    },
  );

  it('pages one status across all users by (created_at DESC, id DESC)', async () => {
    // Arrange
    await arrangeUsersAndProducts();
    const a = await insertKeyboardOrder(anna, '2026-12-03T10:00:00.000Z', 'CONFIRMED');
    await insertKeyboardOrder(anna, '2026-12-04T10:00:00.000Z', 'CREATED');
    const b = await insertKeyboardOrder(boris, '2026-12-02T10:00:00.000Z', 'CONFIRMED');
    const c = await insertKeyboardOrder(anna, '2026-12-02T10:00:00.000Z', 'CONFIRMED');
    await insertKeyboardOrder(boris, '2026-12-05T10:00:00.000Z', 'SHIPPED');

    // Act
    const pages = await allPages(async (cursorPart) => listOrdersByStatus(deps, { status: 'CONFIRMED', limit: 2, ...cursorPart }),
    );

    // Assert
    expect(pages).toEqual([
      {
        items: [
          keyboardOrder(a, anna, '2026-12-03T10:00:00.000Z', 'CONFIRMED'),
          keyboardOrder(c, anna, '2026-12-02T10:00:00.000Z', 'CONFIRMED'),
        ],
        nextCursor: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
      },
      { items: [keyboardOrder(b, boris, '2026-12-02T10:00:00.000Z', 'CONFIRMED')], nextCursor: null },
    ]);
  });

  it('a status nobody has → empty page, nextCursor null', async () => {
    // Arrange
    await arrangeUsersAndProducts();
    await insertKeyboardOrder(anna, '2026-12-01T10:00:00.000Z', 'CREATED');

    // Act
    const page = await listOrdersByStatus(deps, { status: 'SHIPPED', limit: 20 });

    // Assert
    expect(page).toEqual({ items: [], nextCursor: null });
  });

  it.each(INVALID_CURSORS)('a tampered cursor ($label) → InvalidCursorError', async ({ cursor }) => {
    // Act
    const error = await captureRejection(listOrdersByStatus(deps, { status: 'CREATED', limit: 20, cursor }));

    // Assert
    expectInvalidCursor(error);
  });
});
