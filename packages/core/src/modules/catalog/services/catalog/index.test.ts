import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { rejectionOf, testPrisma, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import type { SeededProductRow } from '@orders/core/testing';
import {
  NotFoundError,
  createProduct,
  getProduct,
  listProducts,
  updateProductPrice,
} from '../../../../index.ts';
import type { Product } from '../../../../index.ts';
import { INT4_MAX } from '@orders/contracts';
import {
  OUTBOX_TRIGGER_FAILURE,
  PRICE_CHECK_VIOLATION,
  PRICE_INT4_OVERFLOW,
  SEEDED_AT,
  outboxRows,
  pendingEvent,
  productRows,
  seedProducts,
  withFailingOutboxInsert,
  withOutboxEventTypeBlocked,
} from '../../../../testing/domain-helpers/index.ts';
import { raceBehindRowLock } from '../../../../testing/lock-races/index.ts';
import { waitForLockWaiters } from '../../../../testing/lock-gate/index.ts';

const deps = { prisma: testPrisma };

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const LAPTOP = { id: 1, name: 'Laptop', priceMinor: 129_900 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 2_500 } as const;

function seeded(product: SeededProductRow): Product {
  return { ...product, createdAt: SEEDED_AT, updatedAt: SEEDED_AT };
}

/** Asserts `error` is NotFoundError('product') with the stable code. */
function expectProductNotFound(error: unknown): void {
  expect(error).toBeInstanceOf(NotFoundError);
  expect(error).toMatchObject({ code: 'NOT_FOUND', entity: 'product' });
}

describe('Product domain type', () => {
  it('has exactly id, name, priceMinor (number), createdAt and updatedAt (Date)', () => {
    expectTypeOf<keyof Product>().toEqualTypeOf<'id' | 'name' | 'priceMinor' | 'createdAt' | 'updatedAt'>();
    expectTypeOf<Product['id']>().toEqualTypeOf<number>();
    expectTypeOf<Product['name']>().toEqualTypeOf<string>();
    expectTypeOf<Product['priceMinor']>().toEqualTypeOf<number>();
    expectTypeOf<Product['createdAt']>().toEqualTypeOf<Date>();
    expectTypeOf<Product['updatedAt']>().toEqualTypeOf<Date>();
  });
});

describe('listProducts', () => {
  it('returns an empty list when there are no products', async () => {
    // Act
    const products = await listProducts(deps);

    // Assert
    expect(products).toEqual([]);
  });

  it('returns every product as a full domain object, ordered by id', async () => {
    // Arrange: inserted out of id order, names not in id order either
    await seedProducts([
      { id: 3, name: 'Air purifier', priceMinor: 0 },
      { id: 1, name: 'Zebra lamp', priceMinor: INT4_MAX },
      { id: 2, name: 'Mouse', priceMinor: 2_500 },
    ]);

    // Act
    const products = await listProducts(deps);

    // Assert
    expect(products).toEqual([
      seeded({ id: 1, name: 'Zebra lamp', priceMinor: INT4_MAX }),
      seeded({ id: 2, name: 'Mouse', priceMinor: 2_500 }),
      seeded({ id: 3, name: 'Air purifier', priceMinor: 0 }),
    ]);
  });
});

describe('getProduct', () => {
  it('returns the requested product only', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const product = await getProduct(deps, { productId: 2 });

    // Assert
    expect(product).toEqual(seeded(MOUSE));
  });

  it('rejects a non-existent product id with NotFoundError(product)', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const error = await rejectionOf(getProduct(deps, { productId: 3 }));

    // Assert
    expectProductNotFound(error);
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
  });

  it('rejects any id on an empty catalog with NotFoundError(product)', async () => {
    // Act
    const error = await rejectionOf(getProduct(deps, { productId: 1 }));

    // Assert
    expectProductNotFound(error);
  });
});

describe('createProduct', () => {
  it('inserts the product and returns exactly the stored row', async () => {
    // Act
    const { product } = await createProduct(deps, { name: 'Keyboard', priceMinor: 7_990 });

    // Assert
    const rows = await productRows();
    expect(rows).toEqual([
      { id: 1, name: 'Keyboard', priceMinor: 7_990, createdAt: expect.any(Date), updatedAt: expect.any(Date) },
    ]);
    expect(product).toEqual(rows[0]);
  });

  it('writes exactly one pending product.created event {productId} for the new product', async () => {
    // Act
    const { product } = await createProduct(deps, { name: 'Keyboard', priceMinor: 7_990 });

    // Assert
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: product.id })]);
  });

  it('writes the product and its event in one transaction: another connection sees neither before the commit', async () => {
    // Arrange: the product.created INSERT waits on a gate while its transaction is still open
    const { seenWhileOpen, created } = await withOutboxEventTypeBlocked('product.created', async (gate) => {
      const creating = createProduct(deps, { name: 'Keyboard', priceMinor: 7_990 });
      const settled = Promise.allSettled([creating]);
      await waitForLockWaiters(gate, 1, [creating]);

      // Act: read from another connection after the product INSERT, before the commit
      const seen = { products: await productRows(), events: await outboxRows() };
      return { seenWhileOpen: seen, created: settled };
    });
    const [outcome] = await created;

    // Assert
    expect(seenWhileOpen).toEqual({ products: [], events: [] });
    const rows = await productRows();
    expect(rows).toEqual([
      { id: 1, name: 'Keyboard', priceMinor: 7_990, createdAt: expect.any(Date), updatedAt: expect.any(Date) },
    ]);
    expect(outcome).toEqual({ status: 'fulfilled', value: { product: rows[0], replayed: false } });
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: 1 })]);
  });

  it('outbox INSERT failure rolls back the product (atomicity): no product, no event', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);
    await testPrisma.$executeRaw`SELECT setval('products_id_seq', 2)`;

    await withFailingOutboxInsert(async () => {
      // Act
      const error = await rejectionOf(createProduct(deps, { name: 'Keyboard', priceMinor: 7_990 }));

      // Assert
      expect(toDbErrorInfo(error)).toEqual(OUTBOX_TRIGGER_FAILURE);
    });
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
    expect(await outboxRows()).toEqual([]);
  });

  it('leaves existing products untouched; the event names only the new product', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);
    await testPrisma.$executeRaw`SELECT setval('products_id_seq', 2)`;

    // Act
    const { product } = await createProduct(deps, { name: 'Keyboard', priceMinor: 7_990 });

    // Assert
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE), product]);
    expect(product).toMatchObject({ id: 3, name: 'Keyboard', priceMinor: 7_990 });
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: 3 })]);
  });

  it.each([
    { name: 'price 0 (lowest valid)', priceMinor: 0 },
    { name: 'price int4 max (highest valid)', priceMinor: INT4_MAX },
  ])('accepts $name', async ({ priceMinor }) => {
    // Act
    const { product } = await createProduct(deps, { name: 'Boundary', priceMinor });

    // Assert
    expect(product).toEqual({
      id: 1,
      name: 'Boundary',
      priceMinor,
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
    expect(await productRows()).toEqual([product]);
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: 1 })]);
  });

  it('price -1 (first invalid) is rejected by products_price_minor_check; nothing is stored', async () => {
    // Act
    const error = await rejectionOf(createProduct(deps, { name: 'Negative', priceMinor: -1 }));

    // Assert
    expect(toDbErrorInfo(error)).toEqual(PRICE_CHECK_VIOLATION);
    expect(await productRows()).toEqual([]);
    expect(await outboxRows()).toEqual([]);
  });
});

describe('updateProductPrice', () => {
  it('updates the price, moves updated_at forward and returns the stored row', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const product = await updateProductPrice(deps, { productId: 1, priceMinor: 119_900 });

    // Assert
    const rows = await productRows();
    expect(rows).toEqual([
      { id: 1, name: 'Laptop', priceMinor: 119_900, createdAt: SEEDED_AT, updatedAt: expect.any(Date) },
      seeded(MOUSE),
    ]);
    expect(rows[0]?.updatedAt.getTime()).toBeGreaterThan(SEEDED_AT.getTime());
    expect(product).toEqual(rows[0]);
  });

  it('writes exactly one pending product.price_changed event {productId, oldPriceMinor, newPriceMinor}', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    await updateProductPrice(deps, { productId: 1, priceMinor: 119_900 });

    // Assert
    expect(await outboxRows()).toEqual([
      pendingEvent('product.price_changed', { productId: 1, oldPriceMinor: 129_900, newPriceMinor: 119_900 }),
    ]);
  });

  it.each([
    { name: 'down to 0 (lowest valid)', from: 100, to: 0 },
    { name: 'up from 0', from: 0, to: 1 },
    { name: 'up to int4 max (highest valid)', from: 100, to: INT4_MAX },
  ])('price change $name: stored and reported in the event', async ({ from, to }) => {
    // Arrange
    await seedProducts([{ id: 1, name: 'Item', priceMinor: from }]);

    // Act
    const product = await updateProductPrice(deps, { productId: 1, priceMinor: to });

    // Assert
    expect(product).toMatchObject({ id: 1, name: 'Item', priceMinor: to, createdAt: SEEDED_AT });
    expect(await productRows()).toEqual([product]);
    expect(await outboxRows()).toEqual([
      pendingEvent('product.price_changed', { productId: 1, oldPriceMinor: from, newPriceMinor: to }),
    ]);
  });

  it('consecutive changes produce one event each, chained old -> new, in order', async () => {
    // Arrange
    await seedProducts([LAPTOP]);

    // Act
    await updateProductPrice(deps, { productId: 1, priceMinor: 119_900 });
    await updateProductPrice(deps, { productId: 1, priceMinor: 99_900 });

    // Assert
    expect(await outboxRows()).toEqual([
      pendingEvent('product.price_changed', { productId: 1, oldPriceMinor: 129_900, newPriceMinor: 119_900 }),
      pendingEvent('product.price_changed', { productId: 1, oldPriceMinor: 119_900, newPriceMinor: 99_900 }),
    ]);
    expect(await productRows()).toEqual([
      { ...LAPTOP, priceMinor: 99_900, createdAt: SEEDED_AT, updatedAt: expect.any(Date) },
    ]);
  });

  it('same price: no event, updated_at unchanged, returns the unchanged product', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const product = await updateProductPrice(deps, { productId: 1, priceMinor: 129_900 });

    // Assert
    expect(product).toEqual(seeded(LAPTOP));
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
    expect(await outboxRows()).toEqual([]);
  });

  it('non-existent product: NotFoundError(product), no event, products unchanged', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const error = await rejectionOf(updateProductPrice(deps, { productId: 3, priceMinor: 1_000 }));

    // Assert
    expectProductNotFound(error);
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
    expect(await outboxRows()).toEqual([]);
  });

  it('price -1 (first invalid): rejected by products_price_minor_check; price unchanged, no event', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const error = await rejectionOf(updateProductPrice(deps, { productId: 1, priceMinor: -1 }));

    // Assert
    expect(toDbErrorInfo(error)).toEqual(PRICE_CHECK_VIOLATION);
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
    expect(await outboxRows()).toEqual([]);
  });

  it('price int4 max + 1 (first invalid): rejected with ValueOutOfRange; price unchanged, no event', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    // Act
    const error = await rejectionOf(updateProductPrice(deps, { productId: 1, priceMinor: INT4_MAX + 1 }));

    // Assert
    expect(toDbErrorInfo(error)).toEqual(PRICE_INT4_OVERFLOW);
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
    expect(await outboxRows()).toEqual([]);
  });

  it('outbox INSERT failure rolls back the price update (atomicity)', async () => {
    // Arrange
    await seedProducts([LAPTOP, MOUSE]);

    await withFailingOutboxInsert(async () => {
      // Act
      const error = await rejectionOf(updateProductPrice(deps, { productId: 1, priceMinor: 119_900 }));

      // Assert
      expect(toDbErrorInfo(error)).toEqual(OUTBOX_TRIGGER_FAILURE);
    });
    expect(await productRows()).toEqual([seeded(LAPTOP), seeded(MOUSE)]);
    expect(await outboxRows()).toEqual([]);
  });

  it('two concurrent changes of one product serialise: events chain old -> new and the last one is the final price', async () => {
    // Arrange
    await seedProducts([{ id: 1, name: 'Item', priceMinor: 100 }, MOUSE]);
    const event = (oldPriceMinor: number, newPriceMinor: number) =>
      pendingEvent('product.price_changed', { productId: 1, oldPriceMinor, newPriceMinor });
    const item = (priceMinor: number) => ({
      id: 1,
      name: 'Item',
      priceMinor,
      createdAt: SEEDED_AT,
      updatedAt: expect.any(Date),
    });

    // Act: both calls are in flight (blocked on the row) before either can write
    const results = await raceBehindRowLock(1, 2, () => [
      updateProductPrice(deps, { productId: 1, priceMinor: 200 }),
      updateProductPrice(deps, { productId: 1, priceMinor: 300 }),
    ]);

    // Assert: whichever committed first, the history is a chain from 100 and ends at the stored price
    const state = { events: await outboxRows(), products: await productRows() };
    expect([
      { events: [event(100, 200), event(200, 300)], products: [item(300), seeded(MOUSE)] },
      { events: [event(100, 300), event(300, 200)], products: [item(200), seeded(MOUSE)] },
    ]).toContainEqual(state);
    expect(results.map((product) => product.priceMinor)).toEqual([200, 300]);
  });
});
