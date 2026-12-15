import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { OrderStatus } from '@orders/contracts';
import { rejectionOf, testPrisma, testServiceDeps, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import {
  ALLOWED_TRANSITIONS,
  ConcurrentModificationError,
  InvalidStatusTransitionError,
  changeOrderStatus,
  getOrder,
  getOrderStatusHistory,
  listOrdersByStatus,
} from '../../../../index.ts';
import type { Deps, LogDeps, Order } from '../../../../index.ts';
import { INT4_MAX } from '@orders/contracts';
import {
  OUTBOX_TRIGGER_FAILURE,
  SEEDED_AT,
  outboxRows,
  pendingEvent,
  seedProducts,
  withFailingOutboxInsert,
} from '../../../../testing/domain-helpers/index.ts';
import { fulfilled, rejections } from '../../../../testing/settlements/index.ts';
import { raceBehindOrderLock } from '../../../../testing/lock-races/index.ts';
import { raceBehindOrderDeletion, withOrderRowLocked } from '../../../../testing/order-row-lock/index.ts';
import { waitForLockWaiters } from '../../../../testing/lock-gate/index.ts';
import { CLOCK_SLACK_MS } from '../../../../testing/timeouts/index.ts';
import {
  ORDER_CREATED_AT_ISO,
  dbState,
  expectOrderNotFound,
  historyRows,
  insertOrder,
  orderRows,
} from '../../../../testing/order-helpers/index.ts';
import { ANNA, BORIS, insertUser } from '../../../../testing/users/index.ts';
import type { StatusTransition } from '../../../../shared/errors/types.ts';

const deps = testServiceDeps;

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 199_000 } as const;

const ITEMS = [
  { productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 },
  { productId: MOUSE.id, quantity: 2, unitPriceMinor: 199_000 },
] as const;
const TOTAL_MINOR = 897_000;

const ORDER_CREATED_AT = new Date(ORDER_CREATED_AT_ISO);

interface HistoryStep {
  readonly fromStatus: OrderStatus;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}

/** History rows (after null → CREATED) an order in each status already has, so fixtures obey the invariant. */
const PRIOR_STEPS: Readonly<Record<OrderStatus, readonly HistoryStep[]>> = {
  CREATED: [],
  CONFIRMED: [{ fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T11:00:00.000Z') }],
  SHIPPED: [
    { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: new Date('2026-12-01T11:00:00.000Z') },
    { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED', changedAt: new Date('2026-12-01T12:00:00.000Z') },
  ],
};

let anna = 0;
let boris = 0;

async function arrangeUsersAndProducts(): Promise<void> {
  await seedProducts([KEYBOARD, MOUSE]);
  anna = await insertUser(ANNA.email, ANNA.name);
  boris = await insertUser(BORIS.email, 'Boris');
}

/**
 * Inserts an order of `userId` already in `status` with a consistent history (null → CREATED → … → status) and
 * updated_at = SEEDED_AT, so any later write to the row is observable. Returns its id.
 */
async function insertOrderIn(userId: number, idempotencyKey: string, status: OrderStatus): Promise<number> {
  const orderId = await insertOrder({ userId, idempotencyKey, createdAt: ORDER_CREATED_AT, status, items: ITEMS });
  await testPrisma.orderStatusHistory.createMany({
    data: PRIOR_STEPS[status].map((step) => ({ orderId, ...step })),
  });
  await testPrisma.$executeRaw`UPDATE orders SET updated_at = ${SEEDED_AT} WHERE id = ${orderId}`;
  return orderId;
}

/** Boris's order in `status` (the one acted on) plus Anna's order in the same status (must stay untouched). */
async function arrangeOrders(status: OrderStatus): Promise<{ readonly target: number; readonly bystander: number }> {
  await arrangeUsersAndProducts();
  const bystander = await insertOrderIn(anna, 'anna-1', status);
  const target = await insertOrderIn(boris, 'boris-1', status);
  return { target, bystander };
}

function orderOf(id: number, userId: number, status: OrderStatus): Order {
  return { id, userId, status, createdAt: ORDER_CREATED_AT, items: [...ITEMS], totalMinor: TOTAL_MINOR };
}

async function updatedAtOf(orderId: number): Promise<Date | undefined> {
  const found = await testPrisma.order.findUnique({ where: { id: orderId }, select: { updatedAt: true } });
  return found?.updatedAt;
}

function expectWithinWindow(actual: Date | undefined, before: Date, after: Date): void {
  expect(actual).toBeInstanceOf(Date);
  const time = actual?.getTime() ?? Number.NaN;
  expect(time).toBeGreaterThanOrEqual(before.getTime() - CLOCK_SLACK_MS);
  expect(time).toBeLessThanOrEqual(after.getTime() + CLOCK_SLACK_MS);
}

function expectInvalidTransition(error: unknown, from: OrderStatus, to: OrderStatus): void {
  expect(error).toBeInstanceOf(InvalidStatusTransitionError);
  expect(error).toMatchObject({
    code: 'INVALID_STATUS_TRANSITION',
    from,
    to,
    message: `Order status cannot change from ${from} to ${to}`,
  });
}

function expectConcurrentModification(error: unknown): void {
  expect(error).toBeInstanceOf(ConcurrentModificationError);
  expect(error).toMatchObject({ code: 'CONCURRENT_MODIFICATION', message: 'The resource was modified concurrently' });
}

function statusChanged(
  orderId: number,
  userId: number,
  fromStatus: OrderStatus,
  toStatus: OrderStatus,
): ReturnType<typeof pendingEvent> {
  return pendingEvent('order.status_changed', { orderId, userId, fromStatus, toStatus });
}

/** Per order: the status, and the to_status of its latest history row by (changed_at, id). */
async function statusVsLatestHistory(): Promise<
  { readonly id: number; readonly status: string; readonly latest: string | null }[]
> {
  return testPrisma.$queryRaw`
    SELECT o.id, o.status::text AS status,
      (SELECT h.to_status::text FROM order_status_history h
        WHERE h.order_id = o.id ORDER BY h.changed_at DESC, h.id DESC LIMIT 1) AS latest
    FROM orders o
    ORDER BY o.id`;
}

/** History rows whose from_status is not the previous row's to_status (first row: previous is NULL). */
async function brokenHistoryLinks(): Promise<{ readonly id: number }[]> {
  return testPrisma.$queryRaw`
    SELECT id FROM (
      SELECT id, from_status,
        lag(to_status) OVER (PARTITION BY order_id ORDER BY changed_at, id) AS previous_to
      FROM order_status_history
    ) chained
    WHERE from_status IS DISTINCT FROM previous_to
    ORDER BY id`;
}

/** The status and latest history of every order agree — the order's status is the end of its history chain. */
async function expectStatusInvariant(): Promise<void> {
  const rows = await statusVsLatestHistory();
  expect(rows.map(({ id, latest }) => ({ id, status: latest }))).toEqual(
    rows.map(({ id, status }) => ({ id, status })),
  );
  expect(await brokenHistoryLinks()).toEqual([]);
}

describe('types', () => {
  it('ALLOWED_TRANSITIONS is a readonly lookup; changeOrderStatus(deps, { orderId, toStatus }) resolves to Order', () => {
    expectTypeOf(ALLOWED_TRANSITIONS).toEqualTypeOf<Readonly<Record<OrderStatus, readonly OrderStatus[]>>>();
    expectTypeOf(changeOrderStatus).parameters.toEqualTypeOf<
      [Deps & LogDeps, { readonly orderId: number; readonly toStatus: OrderStatus }]
    >();
    expectTypeOf(changeOrderStatus).returns.toEqualTypeOf<Promise<Order>>();
  });
});

describe('ALLOWED_TRANSITIONS', () => {
  it('is exactly CREATED → CONFIRMED and CONFIRMED → SHIPPED; SHIPPED is final', () => {
    expect(ALLOWED_TRANSITIONS).toEqual({ CREATED: ['CONFIRMED'], CONFIRMED: ['SHIPPED'], SHIPPED: [] });
  });
});

describe('changeOrderStatus: allowed transitions', () => {
  it.each([
    { from: 'CREATED', to: 'CONFIRMED' },
    { from: 'CONFIRMED', to: 'SHIPPED' },
  ] as const satisfies readonly StatusTransition[])(
    '$from → $to: returns the order, updates status, appends history $from → $to and one order.status_changed',
    async ({ from, to }) => {
      // Arrange
      const { target, bystander } = await arrangeOrders(from);
      const before = await dbState();
      const startedAt = new Date();

      // Act
      const result = await changeOrderStatus(deps, { orderId: target, toStatus: to });

      // Assert
      const finishedAt = new Date();
      expect(result).toEqual(orderOf(target, boris, to));
      expect(await getOrder(deps, { userId: boris, orderId: target })).toEqual(result);
      const after = await dbState();
      expect(after.orders).toEqual(before.orders.map((row) => (row.id === target ? { ...row, status: to } : row)));
      expect(after.items).toEqual(before.items);
      expect(after.products).toEqual(before.products);
      expect(after.history).toEqual([
        ...before.history,
        { id: expect.any(Number), orderId: target, fromStatus: from, toStatus: to, changedAt: expect.any(Date) },
      ]);
      expectWithinWindow(after.history.at(-1)?.changedAt, startedAt, finishedAt);
      expect(after.outbox).toEqual([statusChanged(target, boris, from, to)]);
      expectWithinWindow(await updatedAtOf(target), startedAt, finishedAt);
      expect(await updatedAtOf(bystander)).toEqual(SEEDED_AT);
      await expectStatusInvariant();
    },
  );
});

describe('changeOrderStatus: forbidden transitions', () => {
  it.each([
    { from: 'CREATED', to: 'CREATED' },
    { from: 'CREATED', to: 'SHIPPED' },
    { from: 'CONFIRMED', to: 'CREATED' },
    { from: 'CONFIRMED', to: 'CONFIRMED' },
    { from: 'SHIPPED', to: 'CREATED' },
    { from: 'SHIPPED', to: 'CONFIRMED' },
    { from: 'SHIPPED', to: 'SHIPPED' },
  ] as const satisfies readonly StatusTransition[])(
    '$from → $to → InvalidStatusTransitionError { from: $from, to: $to }; nothing is written',
    async ({ from, to }) => {
      // Arrange
      const { target, bystander } = await arrangeOrders(from);
      const before = await dbState();

      // Act
      const error = await rejectionOf(changeOrderStatus(deps, { orderId: target, toStatus: to }));

      // Assert
      expectInvalidTransition(error, from, to);
      expect(await dbState()).toEqual(before);
      expect(await updatedAtOf(target)).toEqual(SEEDED_AT);
      expect(await updatedAtOf(bystander)).toEqual(SEEDED_AT);
    },
  );
});

describe('changeOrderStatus: unknown order', () => {
  it.each(['CREATED', 'CONFIRMED', 'SHIPPED'] as const satisfies readonly OrderStatus[])(
    "the next unused id, → %s → NotFoundError('order') (not a transition error), nothing is written",
    async (toStatus) => {
      // Arrange
      const { target } = await arrangeOrders('CREATED');
      const before = await dbState();

      // Act
      const error = await rejectionOf(changeOrderStatus(deps, { orderId: target + 1, toStatus }));

      // Assert
      expectOrderNotFound(error);
      expect(await dbState()).toEqual(before);
    },
  );

  it("orderId = int4 max (no such order) → NotFoundError('order'), nothing is written", async () => {
    // Arrange
    await arrangeOrders('CREATED');
    const before = await dbState();

    // Act
    const error = await rejectionOf(changeOrderStatus(deps, { orderId: INT4_MAX, toStatus: 'CONFIRMED' }));

    // Assert
    expectOrderNotFound(error);
    expect(await dbState()).toEqual(before);
  });

  it("an empty database → NotFoundError('order'), nothing is written", async () => {
    // Arrange
    const before = await dbState();

    // Act
    const error = await rejectionOf(changeOrderStatus(deps, { orderId: 1, toStatus: 'CONFIRMED' }));

    // Assert
    expectOrderNotFound(error);
    expect(await dbState()).toEqual(before);
  });
});

describe('changeOrderStatus: atomicity', () => {
  it('the outbox insert fails → the trigger error propagates; status, history and updated_at are unchanged', async () => {
    // Arrange
    const { target } = await arrangeOrders('CREATED');
    const before = await dbState();
    let error: unknown;

    // Act
    await withFailingOutboxInsert(async () => {
      error = await rejectionOf(changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' }));
    });

    // Assert
    expect(toDbErrorInfo(error)).toEqual(OUTBOX_TRIGGER_FAILURE);
    expect(await dbState()).toEqual(before);
    expect(await updatedAtOf(target)).toEqual(SEEDED_AT);
  });

  it('after a rolled-back attempt the same transition succeeds once, from the unchanged status', async () => {
    // Arrange
    const { target } = await arrangeOrders('CREATED');
    await withFailingOutboxInsert(async () => {
      await rejectionOf(changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' }));
    });
    const before = await dbState();

    // Act
    const result = await changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' });

    // Assert
    expect(result).toEqual(orderOf(target, boris, 'CONFIRMED'));
    const after = await dbState();
    expect(after.history).toEqual([
      ...before.history,
      {
        id: expect.any(Number),
        orderId: target,
        fromStatus: 'CREATED',
        toStatus: 'CONFIRMED',
        changedAt: expect.any(Date),
      },
    ]);
    expect(after.outbox).toEqual([statusChanged(target, boris, 'CREATED', 'CONFIRMED')]);
  });
});

describe('changeOrderStatus: concurrency', () => {
  it.each([
    { from: 'CREATED', to: 'CONFIRMED' },
    { from: 'CONFIRMED', to: 'SHIPPED' },
  ] as const satisfies readonly StatusTransition[])(
    'two identical $from → $to after both read $from → one succeeds, one ConcurrentModificationError; one history row, one event',
    async ({ from, to }) => {
      // Arrange: both calls have read the order (status = from) and are blocked on its row before either writes
      const { target } = await arrangeOrders(from);
      const before = await dbState();

      // Act
      const results = await raceBehindOrderLock(target, 2, () => [
        changeOrderStatus(deps, { orderId: target, toStatus: to }),
        changeOrderStatus(deps, { orderId: target, toStatus: to }),
      ]);

      // Assert
      expect(fulfilled(results)).toEqual([orderOf(target, boris, to)]);
      const errors = rejections(results);
      expect(errors).toHaveLength(1);
      errors.forEach(expectConcurrentModification);
      const after = await dbState();
      expect(after.orders).toEqual(before.orders.map((row) => (row.id === target ? { ...row, status: to } : row)));
      expect(after.history).toEqual([
        ...before.history,
        { id: expect.any(Number), orderId: target, fromStatus: from, toStatus: to, changedAt: expect.any(Date) },
      ]);
      expect(after.outbox).toEqual([statusChanged(target, boris, from, to)]);
      await expectStatusInvariant();
    },
  );

  it.each([
    { from: 'CONFIRMED', pendingTo: 'SHIPPED', invalidTo: 'CONFIRMED' },
    { from: 'CREATED', pendingTo: 'CONFIRMED', invalidTo: 'SHIPPED' },
    { from: 'CREATED', pendingTo: 'CONFIRMED', invalidTo: 'CREATED' },
  ] as const satisfies readonly { from: OrderStatus; pendingTo: OrderStatus; invalidTo: OrderStatus }[])(
    '$from → $pendingTo in flight, meanwhile → $invalidTo is rejected against the committed $from; the pending one wins alone',
    async ({ from, pendingTo, invalidTo }) => {
      // Arrange
      const { target } = await arrangeOrders(from);
      const before = await dbState();

      // Act: the valid change has read the order and waits on its row; the invalid one runs to the end meanwhile
      const { pending, invalidError } = await withOrderRowLocked(target, async (gate) => {
        const changing = changeOrderStatus(deps, { orderId: target, toStatus: pendingTo });
        const inFlight = Promise.allSettled([changing]);
        await waitForLockWaiters(gate, 1, [changing]);
        const rejected = await rejectionOf(changeOrderStatus(deps, { orderId: target, toStatus: invalidTo }));
        return { pending: inFlight, invalidError: rejected };
      });
      const pendingResults = await pending;

      // Assert
      expectInvalidTransition(invalidError, from, invalidTo);
      expect(rejections(pendingResults)).toEqual([]);
      expect(fulfilled(pendingResults)).toEqual([orderOf(target, boris, pendingTo)]);
      const after = await dbState();
      expect(after.history).toEqual([
        ...before.history,
        { id: expect.any(Number), orderId: target, fromStatus: from, toStatus: pendingTo, changedAt: expect.any(Date) },
      ]);
      expect(after.outbox).toEqual([statusChanged(target, boris, from, pendingTo)]);
      await expectStatusInvariant();
    },
  );
});

describe('changeOrderStatus: order deleted between the read and the conditional UPDATE', () => {
  it.each([
    { from: 'CREATED', to: 'CONFIRMED' },
    { from: 'CONFIRMED', to: 'SHIPPED' },
  ] as const satisfies readonly StatusTransition[])(
    "$from → $to, the order is deleted while the UPDATE waits → NotFoundError('order') (not ConcurrentModificationError); nothing is written",
    async ({ from, to }) => {
      // Arrange: the call has read the order (status = from) and waits on its row; a gate then deletes the order
      const { target, bystander } = await arrangeOrders(from);
      const before = await dbState();

      // Act
      const results = await raceBehindOrderDeletion(target, async () =>
        changeOrderStatus(deps, { orderId: target, toStatus: to }),
      );

      // Assert
      expect(fulfilled(results)).toEqual([]);
      const errors = rejections(results);
      expect(errors).toHaveLength(1);
      errors.forEach(expectOrderNotFound);
      expect(await dbState()).toEqual({
        orders: before.orders.filter(({ id }) => id !== target),
        items: before.items.filter(({ orderId }) => orderId !== target),
        history: before.history.filter(({ orderId }) => orderId !== target),
        outbox: [],
        products: before.products,
      });
      expect(await updatedAtOf(bystander)).toEqual(SEEDED_AT);
      await expectStatusInvariant();
    },
  );
});

describe('changeOrderStatus: history chain', () => {
  it('CREATED → CONFIRMED → SHIPPED: history and events form one chain in order; status = latest history', async () => {
    // Arrange
    const { target, bystander } = await arrangeOrders('CREATED');
    const startedAt = new Date();

    // Act
    const confirmed = await changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' });
    const shipped = await changeOrderStatus(deps, { orderId: target, toStatus: 'SHIPPED' });

    // Assert
    const finishedAt = new Date();
    expect(confirmed).toEqual(orderOf(target, boris, 'CONFIRMED'));
    expect(shipped).toEqual(orderOf(target, boris, 'SHIPPED'));
    const targetHistory = (await historyRows()).filter(({ orderId }) => orderId === target);
    expect(targetHistory.map(({ fromStatus, toStatus }) => ({ fromStatus, toStatus }))).toEqual([
      { fromStatus: null, toStatus: 'CREATED' },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
      { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED' },
    ]);
    const [, confirmedAt, shippedAt] = targetHistory.map(({ changedAt }) => changedAt);
    expectWithinWindow(confirmedAt, startedAt, finishedAt);
    expectWithinWindow(shippedAt, startedAt, finishedAt);
    expect(shippedAt?.getTime()).toBeGreaterThanOrEqual(confirmedAt?.getTime() ?? Number.POSITIVE_INFINITY);
    expect(await getOrderStatusHistory(deps, { userId: boris, orderId: target })).toEqual(
      targetHistory.map(({ fromStatus, toStatus, changedAt }) => ({ fromStatus, toStatus, changedAt })),
    );
    expect(await outboxRows()).toEqual([
      statusChanged(target, boris, 'CREATED', 'CONFIRMED'),
      statusChanged(target, boris, 'CONFIRMED', 'SHIPPED'),
    ]);
    expect((await orderRows()).map(({ id, status }) => ({ id, status }))).toEqual([
      { id: bystander, status: 'CREATED' },
      { id: target, status: 'SHIPPED' },
    ]);
    await expectStatusInvariant();
  });

  it('after the chain, SHIPPED → CONFIRMED is rejected and the invariant still holds', async () => {
    // Arrange
    const { target } = await arrangeOrders('CREATED');
    await changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' });
    await changeOrderStatus(deps, { orderId: target, toStatus: 'SHIPPED' });
    const before = await dbState();

    // Act
    const error = await rejectionOf(changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' }));

    // Assert
    expectInvalidTransition(error, 'SHIPPED', 'CONFIRMED');
    expect(await dbState()).toEqual(before);
    await expectStatusInvariant();
  });
});

describe('changeOrderStatus ↔ listOrdersByStatus', () => {
  it('a confirmed order leaves the CREATED list and appears in the CONFIRMED list', async () => {
    // Arrange
    const { target, bystander } = await arrangeOrders('CREATED');

    // Act
    await changeOrderStatus(deps, { orderId: target, toStatus: 'CONFIRMED' });

    // Assert
    expect(await listOrdersByStatus(deps, { status: 'CREATED', limit: 20 })).toEqual({
      items: [orderOf(bystander, anna, 'CREATED')],
      nextCursor: null,
    });
    expect(await listOrdersByStatus(deps, { status: 'CONFIRMED', limit: 20 })).toEqual({
      items: [orderOf(target, boris, 'CONFIRMED')],
      nextCursor: null,
    });
  });
});
