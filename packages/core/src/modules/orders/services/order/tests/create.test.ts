import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { OrderStatus } from '@orders/contracts';
import { computeOrderRequestHash } from '@orders/core';
import { rejectionOf, seed, testPrisma, testServiceDeps, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import {
  IdempotencyConflictError,
  NotFoundError,
  UnknownProductsError,
  createOrder,
  getOrder,
  updateProductPrice,
} from '../../../../../index.ts';
import type { Order } from '../../../../../index.ts';
import { INT4_MAX, MAX_ORDER_QUANTITY } from '@orders/contracts';
import {
  OUTBOX_TRIGGER_FAILURE,
  outboxRows,
  pendingEvent,
  seedProducts,
  withFailingOutboxInsert,
} from '../../../../../testing/domain-helpers/index.ts';
import { fulfilled, rejections } from '../../../../../testing/settlements/index.ts';
import { raceBehindUncommittedOrder } from '../../../../../testing/lock-races/index.ts';
import { CLOCK_SLACK_MS } from '../../../../../testing/timeouts/index.ts';
import {
  IDEMPOTENCY_KEY,
  ORDER_CREATED_AT_ISO,
  dbState,
  historyRows,
  insertOrder,
  itemRows,
  orderRows,
} from '../../../../../testing/order-helpers/index.ts';
import { ANNA, BORIS, insertUser } from '../../../../../testing/users/index.ts';

const deps = testServiceDeps;

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 199_000 } as const;
const MONITOR = { id: 3, name: 'Monitor', priceMinor: 2_499_000 } as const;

/**
 * SHA-256 hex of the canonical request (ledger ruling, same as @orders/core seed):
 * JSON.stringify of [{productId, quantity}] after merging duplicates, sorted by productId ascending.
 */
const HASH_K1_M2 = '72c55504314a2749d182df3b68e21ab2b9bdb9a144e3a68deb780c259e59f1d5'; // [{1,1},{2,2}] = seed order 1
const HASH_K3_M1 = '4b7c70a8c7c7f30956d7a6a4c5e9825659b45174ce2efcfc745a6219c4daa7fd'; // [{1,3},{2,1}]

let anna = 0;
let boris = 0;

async function arrangeCatalog(): Promise<void> {
  await seedProducts([KEYBOARD, MOUSE, MONITOR]);
  anna = await insertUser(ANNA.email, ANNA.name);
  boris = await insertUser(BORIS.email, 'Boris');
}

function expectWithinWindow(actual: Date, before: Date, after: Date): void {
  expect(actual.getTime()).toBeGreaterThanOrEqual(before.getTime() - CLOCK_SLACK_MS);
  expect(actual.getTime()).toBeLessThanOrEqual(after.getTime() + CLOCK_SLACK_MS);
}

function expectIdempotencyConflict(error: unknown): void {
  expect(error).toBeInstanceOf(IdempotencyConflictError);
  expect(error).toMatchObject({
    code: 'IDEMPOTENCY_CONFLICT',
    message: 'Idempotency key was already used with a different request',
  });
}

describe('Order domain type', () => {
  it('has exactly id, userId, status, createdAt (Date), items and totalMinor (number)', () => {
    expectTypeOf<keyof Order>().toEqualTypeOf<'id' | 'userId' | 'status' | 'createdAt' | 'items' | 'totalMinor'>();
    expectTypeOf<Order['status']>().toEqualTypeOf<OrderStatus>();
    expectTypeOf<Order['createdAt']>().toEqualTypeOf<Date>();
    expectTypeOf<Order['totalMinor']>().toEqualTypeOf<number>();
    expectTypeOf<Order['items']>().toEqualTypeOf<
      readonly { readonly productId: number; readonly quantity: number; readonly unitPriceMinor: number }[]
    >();
  });

  it('createOrder resolves to { order, replayed }', () => {
    expectTypeOf<Awaited<ReturnType<typeof createOrder>>>().toEqualTypeOf<{ order: Order; replayed: boolean }>();
  });
});

describe('createOrder: successful order', () => {
  beforeEach(arrangeCatalog);

  it('writes the order, items at current prices, history null → CREATED and exactly one order.created event', async () => {
    // Arrange
    const before = new Date();

    // Act: items given out of productId order
    const result = await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [
        { productId: MOUSE.id, quantity: 2 },
        { productId: KEYBOARD.id, quantity: 1 },
      ],
    });

    // Assert: returned domain object (items sorted by productId)
    const after = new Date();
    const expectedItems = [
      { productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 },
      { productId: MOUSE.id, quantity: 2, unitPriceMinor: 199_000 },
    ];
    expect(result).toEqual({
      replayed: false,
      order: {
        id: 1,
        userId: anna,
        status: 'CREATED',
        createdAt: expect.any(Date),
        items: expectedItems,
        totalMinor: 897_000,
      },
    });
    expectWithinWindow(result.order.createdAt, before, after);
    // Assert: rows
    expect(await orderRows()).toEqual([
      {
        id: 1,
        userId: anna,
        status: 'CREATED',
        idempotencyKey: IDEMPOTENCY_KEY,
        requestHash: HASH_K1_M2,
        createdAt: result.order.createdAt,
      },
    ]);
    expect(await itemRows()).toEqual(expectedItems.map((item) => ({ orderId: 1, ...item })));
    const history = await historyRows();
    expect(history).toEqual([
      { id: 1, orderId: 1, fromStatus: null, toStatus: 'CREATED', changedAt: expect.any(Date) },
    ]);
    expectWithinWindow(history[0]?.changedAt ?? new Date(0), before, after);
    expect(await outboxRows()).toEqual([
      pendingEvent('order.created', { orderId: 1, userId: anna, totalMinor: 897_000, items: expectedItems }),
    ]);
  });

  it('leaves products untouched', async () => {
    // Arrange
    const productsBefore = (await dbState()).products;

    // Act
    await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [{ productId: MONITOR.id, quantity: 3 }],
    });

    // Assert
    expect((await dbState()).products).toEqual(productsBefore);
  });

  it('merges duplicate productIds by summing quantity (order, items, event and hash)', async () => {
    // Act
    const result = await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [
        { productId: KEYBOARD.id, quantity: 1 },
        { productId: MOUSE.id, quantity: 1 },
        { productId: KEYBOARD.id, quantity: 2 },
      ],
    });

    // Assert
    const expectedItems = [
      { productId: KEYBOARD.id, quantity: 3, unitPriceMinor: 499_000 },
      { productId: MOUSE.id, quantity: 1, unitPriceMinor: 199_000 },
    ];
    expect(result.order.items).toEqual(expectedItems);
    expect(result.order.totalMinor).toBe(1_696_000);
    expect(await itemRows()).toEqual(expectedItems.map((item) => ({ orderId: result.order.id, ...item })));
    expect(await outboxRows()).toEqual([
      pendingEvent('order.created', {
        orderId: result.order.id,
        userId: anna,
        totalMinor: 1_696_000,
        items: expectedItems,
      }),
    ]);
    expect((await orderRows()).map(({ requestHash }) => requestHash)).toEqual([HASH_K3_M1]);
  });

  it('stores request_hash = computeOrderRequestHash(merged items) from @orders/core (one shared canonical form)', async () => {
    // Act
    await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [
        { productId: MOUSE.id, quantity: 1 },
        { productId: KEYBOARD.id, quantity: 2 },
        { productId: KEYBOARD.id, quantity: 1 },
      ],
    });

    // Assert
    const merged = [
      { productId: KEYBOARD.id, quantity: 3 },
      { productId: MOUSE.id, quantity: 1 },
    ];
    expect(computeOrderRequestHash(merged)).toBe(HASH_K3_M1);
    expect((await orderRows()).map(({ requestHash }) => requestHash)).toEqual([computeOrderRequestHash(merged)]);
  });

  it('snapshots the price current at order time, not the price seeded earlier', async () => {
    // Arrange: the price changed before ordering
    await testPrisma.product.update({ where: { id: MOUSE.id }, data: { priceMinor: 210_000 } });

    // Act
    const result = await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [{ productId: MOUSE.id, quantity: 1 }],
    });

    // Assert
    expect(result.order.items).toEqual([{ productId: MOUSE.id, quantity: 1, unitPriceMinor: 210_000 }]);
    expect(await itemRows()).toEqual([
      { orderId: result.order.id, productId: MOUSE.id, quantity: 1, unitPriceMinor: 210_000 },
    ]);
  });

  it('keeps the price snapshot when the product price changes after the order', async () => {
    // Arrange
    const created = await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [
        { productId: MOUSE.id, quantity: 2 },
        { productId: KEYBOARD.id, quantity: 1 },
      ],
    });
    const itemsBefore = await itemRows();

    // Act
    await updateProductPrice(deps, { productId: MOUSE.id, priceMinor: 999_999 });

    // Assert
    expect(await itemRows()).toEqual(itemsBefore);
    expect(await getOrder(deps, { userId: anna, orderId: created.order.id })).toEqual(created.order);
  });

  it('a different key of the same user with the same items creates a second, independent order', async () => {
    // Arrange
    const items = [{ productId: MONITOR.id, quantity: 1 }];
    const first = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items });

    // Act
    const second = await createOrder(deps, { userId: anna, idempotencyKey: 'key-2', items });

    // Assert
    expect(second.replayed).toBe(false);
    expect(second.order.id).toBe(first.order.id + 1);
    expect((await orderRows()).map(({ id, idempotencyKey }) => ({ id, idempotencyKey }))).toEqual([
      { id: first.order.id, idempotencyKey: IDEMPOTENCY_KEY },
      { id: second.order.id, idempotencyKey: 'key-2' },
    ]);
    expect((await outboxRows()).map(({ payload }) => payload)).toEqual([
      { orderId: first.order.id, userId: anna, totalMinor: 2_499_000, items: first.order.items },
      { orderId: second.order.id, userId: anna, totalMinor: 2_499_000, items: second.order.items },
    ]);
  });
});

describe('createOrder: totals are summed exactly beyond int4', () => {
  const CHEAP = { id: 10, name: 'Sticker', priceMinor: 1 } as const;
  const FREE = { id: 11, name: 'Leaflet', priceMinor: 0 } as const;
  const MAX = { id: 12, name: 'Yacht', priceMinor: INT4_MAX } as const;
  const MAX_2 = { id: 13, name: 'Island', priceMinor: INT4_MAX } as const;

  beforeEach(async () => {
    await seedProducts([CHEAP, FREE, MAX, MAX_2]);
    anna = await insertUser(ANNA.email, ANNA.name);
  });

  it.each([
    { label: 'price 0 × 10000 → 0', items: [{ productId: FREE.id, quantity: MAX_ORDER_QUANTITY }], total: 0 },
    { label: 'int4 max × 1 → int4 max', items: [{ productId: MAX.id, quantity: 1 }], total: INT4_MAX },
    {
      label: 'int4 max + 1 → first total beyond int4',
      items: [
        { productId: MAX.id, quantity: 1 },
        { productId: CHEAP.id, quantity: 1 },
      ],
      total: INT4_MAX + 1,
    },
    {
      label: 'int4 max × 10000, twice',
      items: [
        { productId: MAX.id, quantity: MAX_ORDER_QUANTITY },
        { productId: MAX_2.id, quantity: MAX_ORDER_QUANTITY },
      ],
      total: 2 * MAX_ORDER_QUANTITY * INT4_MAX,
    },
  ])('$label', async ({ items, total }) => {
    // Act
    const result = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items });

    // Assert
    expect(result.order.totalMinor).toBe(total);
    expect(await outboxRows()).toEqual([
      pendingEvent('order.created', {
        orderId: result.order.id,
        userId: anna,
        totalMinor: total,
        items: result.order.items,
      }),
    ]);
  });
});

describe('createOrder: rejected requests write nothing', () => {
  beforeEach(arrangeCatalog);

  /** Some unrelated data that must survive every rejected call unchanged. */
  async function arrangeExistingOrder(): Promise<void> {
    await insertOrder({
      userId: boris,
      idempotencyKey: 'existing',
      createdAt: new Date(ORDER_CREATED_AT_ISO),
      items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 }],
    });
  }

  it('unknown user → NotFoundError("user")', async () => {
    // Arrange
    await arrangeExistingOrder();
    const before = await dbState();

    // Act
    const error = await rejectionOf(
      createOrder(deps, {
        userId: 999,
        idempotencyKey: IDEMPOTENCY_KEY,
        items: [{ productId: KEYBOARD.id, quantity: 1 }],
      }),
    );

    // Assert
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({ code: 'NOT_FOUND', entity: 'user', message: 'user not found' });
    expect(await dbState()).toEqual(before);
  });

  it('unknown products → UnknownProductsError listing every missing id once, ascending', async () => {
    // Arrange
    await arrangeExistingOrder();
    const before = await dbState();

    // Act: one known product between them, 999 requested twice
    const error = await rejectionOf(
      createOrder(deps, {
        userId: anna,
        idempotencyKey: IDEMPOTENCY_KEY,
        items: [
          { productId: 999, quantity: 1 },
          { productId: KEYBOARD.id, quantity: 1 },
          { productId: 998, quantity: 2 },
          { productId: 999, quantity: 3 },
        ],
      }),
    );

    // Assert
    expect(error).toBeInstanceOf(UnknownProductsError);
    expect(error).toMatchObject({
      code: 'UNKNOWN_PRODUCTS',
      productIds: [998, 999],
      message: 'Unknown products: 998, 999',
    });
    expect(await dbState()).toEqual(before);
  });

  it('a single unknown product among known ones is still rejected (boundary: one missing id)', async () => {
    // Arrange
    const before = await dbState();

    // Act
    const error = await rejectionOf(
      createOrder(deps, {
        userId: anna,
        idempotencyKey: IDEMPOTENCY_KEY,
        items: [
          { productId: KEYBOARD.id, quantity: 1 },
          { productId: MONITOR.id + 1, quantity: 1 },
        ],
      }),
    );

    // Assert
    expect(error).toMatchObject({ code: 'UNKNOWN_PRODUCTS', productIds: [MONITOR.id + 1] });
    expect(await dbState()).toEqual(before);
  });

  it('unknown user and unknown products → the user is checked first', async () => {
    // Arrange
    const before = await dbState();

    // Act
    const error = await rejectionOf(
      createOrder(deps, { userId: 999, idempotencyKey: IDEMPOTENCY_KEY, items: [{ productId: 999, quantity: 1 }] }),
    );

    // Assert
    expect(error).toMatchObject({ code: 'NOT_FOUND', entity: 'user' });
    expect(await dbState()).toEqual(before);
  });

  it('a failing outbox insert rolls back the order, its items and its history', async () => {
    // Arrange
    await arrangeExistingOrder();
    const before = await dbState();
    let error: unknown;

    // Act
    await withFailingOutboxInsert(async () => {
      error = await rejectionOf(
        createOrder(deps, {
          userId: anna,
          idempotencyKey: IDEMPOTENCY_KEY,
          items: [{ productId: KEYBOARD.id, quantity: 1 }],
        }),
      );
    });

    // Assert
    expect(toDbErrorInfo(error)).toEqual(OUTBOX_TRIGGER_FAILURE);
    expect(await dbState()).toEqual(before);
  });

  it('a rolled-back attempt does not burn the idempotency key: the retry creates the order', async () => {
    // Arrange
    await withFailingOutboxInsert(async () => {
      await rejectionOf(
        createOrder(deps, {
          userId: anna,
          idempotencyKey: IDEMPOTENCY_KEY,
          items: [{ productId: KEYBOARD.id, quantity: 1 }],
        }),
      );
    });

    // Act
    const retry = await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [{ productId: KEYBOARD.id, quantity: 1 }],
    });

    // Assert
    expect(retry.replayed).toBe(false);
    expect((await orderRows()).map(({ id, idempotencyKey }) => ({ id, idempotencyKey }))).toEqual([
      { id: retry.order.id, idempotencyKey: IDEMPOTENCY_KEY },
    ]);
    expect(await outboxRows()).toEqual([
      pendingEvent('order.created', {
        orderId: retry.order.id,
        userId: anna,
        totalMinor: 499_000,
        items: retry.order.items,
      }),
    ]);
  });
});

describe('createOrder: idempotency', () => {
  beforeEach(arrangeCatalog);

  const ORIGINAL_ITEMS = [
    { productId: KEYBOARD.id, quantity: 1 },
    { productId: MOUSE.id, quantity: 2 },
  ];

  it('replays the same request: same order, replayed: true, no new rows', async () => {
    // Arrange
    const original = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });
    const before = await dbState();

    // Act
    const replay = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });

    // Assert
    expect(replay).toEqual({ replayed: true, order: original.order });
    expect(await dbState()).toEqual(before);
  });

  it.each([
    {
      label: 'items in another order',
      items: [
        { productId: MOUSE.id, quantity: 2 },
        { productId: KEYBOARD.id, quantity: 1 },
      ],
    },
    {
      label: 'a quantity split into duplicates',
      items: [
        { productId: MOUSE.id, quantity: 1 },
        { productId: KEYBOARD.id, quantity: 1 },
        { productId: MOUSE.id, quantity: 1 },
      ],
    },
  ])('replays the same canonical request given as $label', async ({ items }) => {
    // Arrange
    const original = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });
    const before = await dbState();

    // Act
    const replay = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items });

    // Assert
    expect(replay).toEqual({ replayed: true, order: original.order });
    expect(await dbState()).toEqual(before);
  });

  it('replay returns the stored price snapshot even after the price changed', async () => {
    // Arrange
    const original = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });
    await updateProductPrice(deps, { productId: MOUSE.id, priceMinor: 250_000 });
    const before = await dbState();

    // Act
    const replay = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });

    // Assert
    expect(replay).toEqual({ replayed: true, order: original.order });
    expect(replay.order.items).toEqual([
      { productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 },
      { productId: MOUSE.id, quantity: 2, unitPriceMinor: 199_000 },
    ]);
    expect(await dbState()).toEqual(before);
  });

  it('replay returns the order as it is now (current status), not a copy of the first response', async () => {
    // Arrange
    const original = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });
    await testPrisma.order.update({ where: { id: original.order.id }, data: { status: 'CONFIRMED' } });

    // Act
    const replay = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });

    // Assert
    expect(replay).toEqual({ replayed: true, order: { ...original.order, status: 'CONFIRMED' } });
  });

  it.each([
    {
      label: 'a different quantity',
      items: [
        { productId: KEYBOARD.id, quantity: 1 },
        { productId: MOUSE.id, quantity: 3 },
      ],
    },
    { label: 'one product fewer', items: [{ productId: KEYBOARD.id, quantity: 1 }] },
    {
      label: 'one product more',
      items: [...ORIGINAL_ITEMS, { productId: MONITOR.id, quantity: 1 }],
    },
    {
      label: 'another product',
      items: [
        { productId: KEYBOARD.id, quantity: 1 },
        { productId: MONITOR.id, quantity: 2 },
      ],
    },
  ])('same key with $label → IdempotencyConflictError, nothing written', async ({ items }) => {
    // Arrange
    await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });
    const before = await dbState();

    // Act
    const error = await rejectionOf(createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items }));

    // Assert
    expectIdempotencyConflict(error);
    expect(await dbState()).toEqual(before);
  });

  it('the same key of another user is independent: a new order', async () => {
    // Arrange
    const annas = await createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ORIGINAL_ITEMS });

    // Act: same key, even a different body
    const boriss = await createOrder(deps, {
      userId: boris,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [{ productId: MONITOR.id, quantity: 1 }],
    });

    // Assert
    expect(boriss).toEqual({
      replayed: false,
      order: {
        id: annas.order.id + 1,
        userId: boris,
        status: 'CREATED',
        createdAt: expect.any(Date),
        items: [{ productId: MONITOR.id, quantity: 1, unitPriceMinor: 2_499_000 }],
        totalMinor: 2_499_000,
      },
    });
    expect((await orderRows()).map(({ id, userId, idempotencyKey }) => ({ id, userId, idempotencyKey }))).toEqual([
      { id: annas.order.id, userId: anna, idempotencyKey: IDEMPOTENCY_KEY },
      { id: boriss.order.id, userId: boris, idempotencyKey: IDEMPOTENCY_KEY },
    ]);
    expect((await outboxRows()).map(({ payload }) => payload)).toEqual([
      { orderId: annas.order.id, userId: anna, totalMinor: 897_000, items: annas.order.items },
      { orderId: boriss.order.id, userId: boris, totalMinor: 2_499_000, items: boriss.order.items },
    ]);
  });
});

describe('createOrder ↔ @orders/core seed (one canonical request hash)', () => {
  it('replays a seeded order by its seed key and items: same hash as seed → replayed, nothing written', async () => {
    // Arrange: seed order 1 = anna, seed-order-1, keyboard×1 + mouse×2; mouse price changed after it
    const seeded = await seed(testPrisma);
    const before = await dbState();

    // Act: items in another order
    const replay = await createOrder(deps, {
      userId: seeded.users.anna,
      idempotencyKey: 'seed-order-1',
      items: [
        { productId: seeded.products.mouse, quantity: 2 },
        { productId: seeded.products.keyboard, quantity: 1 },
      ],
    });

    // Assert
    expect(replay).toEqual({
      replayed: true,
      order: {
        id: 1,
        userId: seeded.users.anna,
        status: 'SHIPPED',
        createdAt: new Date(ORDER_CREATED_AT_ISO),
        items: [
          { productId: seeded.products.keyboard, quantity: 1, unitPriceMinor: 499_000 },
          { productId: seeded.products.mouse, quantity: 2, unitPriceMinor: 199_000 },
        ],
        totalMinor: 897_000,
      },
    });
    expect(await dbState()).toEqual(before);
  });

  it('a new order with the items of seed order 1 stores the very hash seed stored', async () => {
    // Arrange
    const seeded = await seed(testPrisma);

    // Act
    const created = await createOrder(deps, {
      userId: seeded.users.boris,
      idempotencyKey: 'fresh-key',
      items: [
        { productId: seeded.products.keyboard, quantity: 1 },
        { productId: seeded.products.mouse, quantity: 2 },
      ],
    });

    // Assert
    const hashes = new Map((await orderRows()).map(({ id, requestHash }) => [id, requestHash]));
    expect(hashes.get(created.order.id)).toBe(HASH_K1_M2);
    expect(hashes.get(1)).toBe(HASH_K1_M2);
  });
});

describe('createOrder: concurrent requests with one key', () => {
  beforeEach(arrangeCatalog);

  const ITEMS = [
    { productId: KEYBOARD.id, quantity: 1 },
    { productId: MOUSE.id, quantity: 2 },
  ];

  it('5 identical requests → exactly one order and one event; 4 calls are replays of it', async () => {
    // Arrange: every contender's INSERT waits behind an uncommitted row with the same (user, key), which then vanishes
    const gateRow = { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'gate-row-rolled-back' };

    // Act
    const results = await raceBehindUncommittedOrder(gateRow, 'rollback', 5, () =>
      Array.from({ length: 5 }, async () =>
        createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ITEMS }),
      ),
    );

    // Assert
    expect(rejections(results)).toEqual([]);
    const outcomes = fulfilled(results);
    const winner = outcomes.find(({ replayed }) => !replayed);
    expect(outcomes.map(({ replayed }) => replayed).toSorted((a, b) => Number(a) - Number(b))).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
    expect(outcomes.map(({ order }) => order)).toEqual(Array.from({ length: 5 }, () => winner?.order));
    const expectedItems = [
      { productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 },
      { productId: MOUSE.id, quantity: 2, unitPriceMinor: 199_000 },
    ];
    expect(winner?.order).toEqual({
      id: expect.any(Number),
      userId: anna,
      status: 'CREATED',
      createdAt: expect.any(Date),
      items: expectedItems,
      totalMinor: 897_000,
    });
    const orderId = winner?.order.id ?? 0;
    expect(await orderRows()).toEqual([
      {
        id: orderId,
        userId: anna,
        status: 'CREATED',
        idempotencyKey: IDEMPOTENCY_KEY,
        requestHash: HASH_K1_M2,
        createdAt: winner?.order.createdAt,
      },
    ]);
    expect(await itemRows()).toEqual(expectedItems.map((item) => ({ orderId, ...item })));
    expect(
      (await historyRows()).map(({ orderId: id, fromStatus, toStatus }) => ({ id, fromStatus, toStatus })),
    ).toEqual([{ id: orderId, fromStatus: null, toStatus: 'CREATED' }]);
    expect(await outboxRows()).toEqual([
      pendingEvent('order.created', { orderId, userId: anna, totalMinor: 897_000, items: expectedItems }),
    ]);
  });

  it('5 requests losing to a concurrently committed order with another body → 5 × IdempotencyConflictError, nothing written', async () => {
    // Arrange: the gate commits an order with the same (user, key) but a different request hash
    const gateRow = { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-of-another-request' };

    // Act
    const results = await raceBehindUncommittedOrder(gateRow, 'commit', 5, () =>
      Array.from({ length: 5 }, async () =>
        createOrder(deps, { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, items: ITEMS }),
      ),
    );

    // Assert
    expect(fulfilled(results)).toEqual([]);
    const errors = rejections(results);
    expect(errors).toHaveLength(5);
    errors.forEach(expectIdempotencyConflict);
    expect(
      (await orderRows()).map(({ userId, idempotencyKey, requestHash }) => ({ userId, idempotencyKey, requestHash })),
    ).toEqual([gateRow]);
    expect(await itemRows()).toEqual([]);
    expect(await historyRows()).toEqual([]);
    expect(await outboxRows()).toEqual([]);
  });
});
