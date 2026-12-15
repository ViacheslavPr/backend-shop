import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, testServiceDeps, truncateAll } from '@orders/core/testing';
import { appendOutboxEvent, changeOrderStatus, createOrder, issueRefreshToken } from '../../index.ts';
import { seedProducts } from '../../testing/domain-helpers/index.ts';
import { insertOrder } from '../../testing/order-helpers/index.ts';
import { ANNA, insertUser } from '../../testing/users/index.ts';
import { TEST_NOW } from '../../testing/test-now/index.ts';

// ---------------------------------------------------------------------------
// FW4: ordering-relevant timestamps written by business-logic come from the database clock at
// insert time (clock_timestamp() column defaults, migration №3), never from the app host and never
// through a JS Date (which would truncate them to milliseconds). Everything is compared in SQL at
// full microsecond precision against a window read from the same DB clock.
// ---------------------------------------------------------------------------

const deps = testServiceDeps;

/** How many rows each operation writes; with real microseconds, all of them landing on a whole millisecond is ~1e-15. */
const RUNS = 5;

const T0 = TEST_NOW;
const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;

/** A DB clock reading as PostgreSQL text, so it keeps its microseconds (a JS Date would not). */
type DbInstant = string;

/** One written timestamp: is it inside the DB-clock window, and its microseconds within the millisecond. */
interface StampCheck {
  readonly inside: boolean;
  readonly subMs: number;
}

interface DbWindow {
  readonly from: DbInstant;
  readonly to: DbInstant;
}

async function dbInstant(): Promise<DbInstant> {
  const [row] = await testPrisma.$queryRaw<{ now: string }[]>`SELECT clock_timestamp()::text AS now`;
  if (row === undefined) {
    throw new Error('clock_timestamp() returned no row');
  }
  return row.now;
}

/** Runs `act` between two DB clock readings. */
async function withinDbWindow(act: () => Promise<void>): Promise<DbWindow> {
  const from = await dbInstant();
  await act();
  const to = await dbInstant();
  return { from, to };
}

async function runTimes(times: number, act: (run: number) => Promise<unknown>): Promise<void> {
  for (let run = 1; run <= times; run += 1) {
    await act(run);
  }
}

const EXPECTED_INSIDE: readonly StampCheck[] = Array.from({ length: RUNS }, () => ({
  inside: true,
  subMs: expect.any(Number),
}));

/** Every stamp lies in the window, and they are not all truncated to whole milliseconds. */
function expectDbClockStamps(stamps: readonly StampCheck[]): void {
  expect(stamps).toEqual(EXPECTED_INSIDE);
  expect(stamps.map(({ subMs }) => subMs).every((subMs) => subMs === 0)).toBe(false);
}

async function outboxStamps(type: string, window: DbWindow): Promise<StampCheck[]> {
  return testPrisma.$queryRaw<StampCheck[]>`
    SELECT occurred_at BETWEEN ${window.from}::timestamptz AND ${window.to}::timestamptz AS inside,
           (extract(microseconds FROM occurred_at)::bigint % 1000)::int AS "subMs"
    FROM outbox_events WHERE type = ${type} ORDER BY occurred_at, id`;
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('DB clock: timestamps come from clock_timestamp() at insert, with microsecond precision', () => {
  it('appendOutboxEvent: occurred_at of every event lies in the DB-clock window and is not truncated to ms', async () => {
    // Act
    const window = await withinDbWindow(async () =>
      runTimes(RUNS, async (run) =>
        testPrisma.$transaction(async (tx) =>
          appendOutboxEvent(tx, 'product.price_changed', { productId: run, oldPriceMinor: 1, newPriceMinor: 2 }),
        ),
      ),
    );

    // Assert
    expectDbClockStamps(await outboxStamps('product.price_changed', window));
  });

  it('issueRefreshToken: created_at of every token lies in the DB-clock window and is not truncated to ms', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.name);

    // Act
    const window = await withinDbWindow(async () =>
      runTimes(RUNS, async () => issueRefreshToken(deps, { userId, now: T0 })),
    );

    // Assert
    const stamps = await testPrisma.$queryRaw<StampCheck[]>`
      SELECT created_at BETWEEN ${window.from}::timestamptz AND ${window.to}::timestamptz AS inside,
             (extract(microseconds FROM created_at)::bigint % 1000)::int AS "subMs"
      FROM refresh_tokens ORDER BY created_at, id`;
    expectDbClockStamps(stamps);
  });

  describe('createOrder', () => {
    let window: DbWindow = { from: '', to: '' };

    beforeEach(async () => {
      await seedProducts([KEYBOARD]);
      const userId = await insertUser(ANNA.email, ANNA.name);
      window = await withinDbWindow(async () =>
        runTimes(RUNS, async (run) =>
          createOrder(deps, { userId, idempotencyKey: `key-${run}`, items: [{ productId: KEYBOARD.id, quantity: 1 }] }),
        ),
      );
    });

    it('orders.created_at lies in the DB-clock window and is not truncated to ms', async () => {
      const stamps = await testPrisma.$queryRaw<StampCheck[]>`
        SELECT created_at BETWEEN ${window.from}::timestamptz AND ${window.to}::timestamptz AS inside,
               (extract(microseconds FROM created_at)::bigint % 1000)::int AS "subMs"
        FROM orders ORDER BY id`;
      expectDbClockStamps(stamps);
    });

    it('order_status_history.changed_at (null → CREATED) lies in the DB-clock window and is not truncated to ms', async () => {
      const stamps = await testPrisma.$queryRaw<StampCheck[]>`
        SELECT changed_at BETWEEN ${window.from}::timestamptz AND ${window.to}::timestamptz AS inside,
               (extract(microseconds FROM changed_at)::bigint % 1000)::int AS "subMs"
        FROM order_status_history ORDER BY id`;
      expectDbClockStamps(stamps);
    });

    it('order.created outbox occurred_at lies in the DB-clock window and is not truncated to ms', async () => {
      expectDbClockStamps(await outboxStamps('order.created', window));
    });
  });

  describe('changeOrderStatus', () => {
    let window: DbWindow = { from: '', to: '' };

    beforeEach(async () => {
      await seedProducts([KEYBOARD]);
      const userId = await insertUser(ANNA.email, ANNA.name);
      const orderIds: number[] = [];
      await runTimes(RUNS, async (run) => {
        orderIds.push(
          await insertOrder({
            userId,
            idempotencyKey: `key-${run}`,
            createdAt: T0,
            items: [{ productId: KEYBOARD.id, quantity: 1, unitPriceMinor: KEYBOARD.priceMinor }],
          }),
        );
      });
      window = await withinDbWindow(async () => {
        for (const orderId of orderIds) {
          await changeOrderStatus(deps, { orderId, toStatus: 'CONFIRMED' });
        }
      });
    });

    it('the CREATED → CONFIRMED history rows get changed_at in the DB-clock window, not truncated to ms', async () => {
      const stamps = await testPrisma.$queryRaw<StampCheck[]>`
        SELECT changed_at BETWEEN ${window.from}::timestamptz AND ${window.to}::timestamptz AS inside,
               (extract(microseconds FROM changed_at)::bigint % 1000)::int AS "subMs"
        FROM order_status_history WHERE to_status = 'CONFIRMED' ORDER BY id`;
      expectDbClockStamps(stamps);
    });

    it('order.status_changed outbox occurred_at lies in the DB-clock window and is not truncated to ms', async () => {
      expectDbClockStamps(await outboxStamps('order.status_changed', window));
    });
  });
});
