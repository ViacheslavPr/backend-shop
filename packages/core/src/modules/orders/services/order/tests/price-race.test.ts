import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, testServiceDeps, truncateAll } from '@orders/core/testing';
import { createOrder, updateProductPrice } from '../../../../../index.ts';
import {
  outboxRows,
  pendingEvent,
  productRows,
  seedProducts,
  withOutboxEventTypeBlocked,
} from '../../../../../testing/domain-helpers/index.ts';
import { settlesWithin } from '../../../../../testing/settlements/index.ts';
import { waitForLockWaiters } from '../../../../../testing/lock-gate/index.ts';
import { IDEMPOTENCY_KEY, itemRows } from '../../../../../testing/order-helpers/index.ts';
import { TEST_RACE_MS } from '../../../../../testing/timeouts/index.ts';
import { ANNA, insertUser } from '../../../../../testing/users/index.ts';

// ---------------------------------------------------------------------------
// FW6: updateProductPrice serializes price changes with a row lock that must not conflict with the
// FOR KEY SHARE lock the order_items → products FK check takes (FOR NO KEY UPDATE, not FOR UPDATE).
// A price change in flight therefore never blocks a concurrent createOrder on the same product.
// ---------------------------------------------------------------------------

const deps = testServiceDeps;

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const NEW_PRICE = 549_000;

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('updateProductPrice ↔ createOrder on the same product', () => {
  it('createOrder completes at the committed price while a price change of that product holds its lock', async () => {
    // Arrange
    await seedProducts([KEYBOARD]);
    const anna = await insertUser(ANNA.email, ANNA.name);

    // Act: the price change locks and updates the product, then stays open (its outbox insert is held);
    // meanwhile an order for the same product is placed.
    const { orderOutcome, order, priceChange } = await withOutboxEventTypeBlocked(
      'product.price_changed',
      async (gate) => {
        const changing = updateProductPrice(deps, { productId: KEYBOARD.id, priceMinor: NEW_PRICE });
        const inFlight = Promise.allSettled([changing]);
        await waitForLockWaiters(gate, 1, [changing]);
        const placing = createOrder(deps, {
          userId: anna,
          idempotencyKey: IDEMPOTENCY_KEY,
          items: [{ productId: KEYBOARD.id, quantity: 2 }],
        });
        const outcome = await settlesWithin(placing, TEST_RACE_MS);
        return { orderOutcome: outcome, order: Promise.allSettled([placing]), priceChange: inFlight };
      },
    );
    const [placed] = await order;
    const [changed] = await priceChange;

    // Assert: the order did not wait for the price change and used the price committed before it
    expect(orderOutcome).toBe('settled');
    expect(placed).toEqual({
      status: 'fulfilled',
      value: {
        replayed: false,
        order: {
          id: 1,
          userId: anna,
          status: 'CREATED',
          createdAt: expect.any(Date),
          items: [{ productId: KEYBOARD.id, quantity: 2, unitPriceMinor: KEYBOARD.priceMinor }],
          totalMinor: 998_000,
        },
      },
    });
    expect(changed).toEqual({
      status: 'fulfilled',
      value: { ...KEYBOARD, priceMinor: NEW_PRICE, createdAt: expect.any(Date), updatedAt: expect.any(Date) },
    });
    expect(await itemRows()).toEqual([
      { orderId: 1, productId: KEYBOARD.id, quantity: 2, unitPriceMinor: KEYBOARD.priceMinor },
    ]);
    expect((await productRows()).map(({ id, priceMinor }) => ({ id, priceMinor }))).toEqual([
      { id: KEYBOARD.id, priceMinor: NEW_PRICE },
    ]);
    const events = await outboxRows();
    expect(events.toSorted((a, b) => a.type.localeCompare(b.type))).toEqual([
      pendingEvent('order.created', {
        orderId: 1,
        userId: anna,
        totalMinor: 998_000,
        items: [{ productId: KEYBOARD.id, quantity: 2, unitPriceMinor: KEYBOARD.priceMinor }],
      }),
      pendingEvent('product.price_changed', {
        productId: KEYBOARD.id,
        oldPriceMinor: KEYBOARD.priceMinor,
        newPriceMinor: NEW_PRICE,
      }),
    ]);
  });
});
