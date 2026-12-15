import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { rejectionOf, testPrisma, testServiceDeps, truncateAll } from '@orders/core/testing';
import type { ProductKeyRow } from '@orders/core/testing';
import { IdempotencyConflictError, createProduct, updateProductPrice } from '../../../../../index.ts';
import { expectedSha256Hex } from '../../../../../testing/sha256-hex-oracle/index.ts';
import { outboxRows, pendingEvent, productRows } from '../../../../../testing/domain-helpers/index.ts';
import { raceBehindUncommittedProduct } from '../../../../../testing/lock-races/index.ts';

const deps = testServiceDeps;
const PRODUCT_KEY = 'product-key-1';
/** IdempotencyKey's lower bound: one printable ASCII character. */
const SHORTEST_KEY = 'k';
const KEYBOARD = { name: 'Keyboard', priceMinor: 7_990 } as const;
const KEYBOARD_HASH = expectedSha256Hex('{"name":"Keyboard","priceMinor":7990}');
/** Enough concurrent requests that some of them lose the race at the unique index, not only at the first read. */
const CONCURRENT_REQUESTS = 8;

async function storedKeys(): Promise<ProductKeyRow[]> {
  return testPrisma.product.findMany({
    select: { id: true, idempotencyKey: true, requestHash: true },
    orderBy: { id: 'asc' },
  });
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('createProduct: without an idempotency key (the old behaviour)', () => {
  it('creates a new product on every call, stores no key, and never reports a replay', async () => {
    // Act
    const first = await createProduct(deps, KEYBOARD);
    const second = await createProduct(deps, KEYBOARD);

    // Assert
    const rows = await productRows();
    expect([first, second]).toEqual([
      { product: rows[0], replayed: false },
      { product: rows[1], replayed: false },
    ]);
    expect(await storedKeys()).toEqual([
      { id: 1, idempotencyKey: null, requestHash: null },
      { id: 2, idempotencyKey: null, requestHash: null },
    ]);
    expect(await outboxRows()).toEqual([
      pendingEvent('product.created', { productId: 1 }),
      pendingEvent('product.created', { productId: 2 }),
    ]);
  });
});

describe('createProduct: with an idempotency key', () => {
  it('creates the product once and stores the key with the request hash', async () => {
    // Act
    const result = await createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY });

    // Assert
    const rows = await productRows();
    expect(rows).toEqual([{ id: 1, ...KEYBOARD, createdAt: expect.any(Date), updatedAt: expect.any(Date) }]);
    expect(result).toEqual({ product: rows[0], replayed: false });
    expect(await storedKeys()).toEqual([{ id: 1, idempotencyKey: PRODUCT_KEY, requestHash: KEYBOARD_HASH }]);
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: 1 })]);
  });

  it('replays the same request: the stored product as it is now, replayed true, nothing written', async () => {
    // Arrange: the product's price changed after it was created
    await createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY });
    await updateProductPrice(deps, { productId: 1, priceMinor: 8_500 });
    const eventsBefore = await outboxRows();

    // Act
    const replay = await createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY });

    // Assert
    const rows = await productRows();
    expect(rows).toEqual([
      { id: 1, name: 'Keyboard', priceMinor: 8_500, createdAt: expect.any(Date), updatedAt: expect.any(Date) },
    ]);
    expect(replay).toEqual({ product: rows[0], replayed: true });
    expect(await outboxRows()).toEqual(eventsBefore);
  });

  it.each([
    ['another name', { name: 'Mouse', priceMinor: KEYBOARD.priceMinor }],
    ['another price', { name: KEYBOARD.name, priceMinor: KEYBOARD.priceMinor + 1 }],
  ])('rejects %s under a used key with IdempotencyConflictError and writes nothing', async (_case, other) => {
    // Arrange
    await createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY });
    const before = { products: await productRows(), events: await outboxRows() };

    // Act
    const error = await rejectionOf(createProduct(deps, { ...other, idempotencyKey: PRODUCT_KEY }));

    // Assert
    expect(error).toBeInstanceOf(IdempotencyConflictError);
    expect({ products: await productRows(), events: await outboxRows() }).toEqual(before);
  });

  it('keeps keys apart: another key creates another product', async () => {
    // Act
    await createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY });
    const other = await createProduct(deps, { ...KEYBOARD, idempotencyKey: 'product-key-2' });

    // Assert
    expect(other.replayed).toBe(false);
    expect(await storedKeys()).toEqual([
      { id: 1, idempotencyKey: PRODUCT_KEY, requestHash: KEYBOARD_HASH },
      { id: 2, idempotencyKey: 'product-key-2', requestHash: KEYBOARD_HASH },
    ]);
  });

  it('a request without a key never replays a keyed product', async () => {
    // Arrange
    await createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY });

    // Act
    const plain = await createProduct(deps, KEYBOARD);

    // Assert
    expect(plain).toMatchObject({ product: { id: 2 }, replayed: false });
  });
});

describe('createProduct: concurrent requests with one key', () => {
  it('identical requests at once create one product and one product.created event; the others replay it', async () => {
    // Act
    const results = await Promise.all(
      Array.from({ length: CONCURRENT_REQUESTS }, async () =>
        createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY }),
      ),
    );

    // Assert
    const rows = await productRows();
    expect(rows).toHaveLength(1);
    expect(results.filter(({ replayed }) => !replayed)).toEqual([{ product: rows[0], replayed: false }]);
    expect(results.filter(({ replayed }) => replayed)).toEqual(
      Array.from({ length: CONCURRENT_REQUESTS - 1 }, () => ({ product: rows[0], replayed: true })),
    );
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: rows[0]?.id })]);
  });

  it('different requests at once under one key: exactly one wins, every other one gets IdempotencyConflictError', async () => {
    // Act
    const outcomes = await Promise.allSettled(
      Array.from({ length: CONCURRENT_REQUESTS }, async (_unused, index) =>
        createProduct(deps, { name: `Product ${String(index)}`, priceMinor: 100, idempotencyKey: PRODUCT_KEY }),
      ),
    );

    // Assert
    const rows = await productRows();
    expect(rows).toHaveLength(1);
    const winners = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    expect(winners).toEqual([{ status: 'fulfilled', value: { product: rows[0], replayed: false } }]);
    const losers = outcomes.flatMap((outcome): unknown[] => (outcome.status === 'rejected' ? [outcome.reason] : []));
    expect(losers).toHaveLength(CONCURRENT_REQUESTS - 1);
    for (const reason of losers) {
      expect(reason).toBeInstanceOf(IdempotencyConflictError);
    }
    expect(await outboxRows()).toEqual([pendingEvent('product.created', { productId: rows[0]?.id })]);
  });
});

describe('createProduct: losing the race at the unique index, deterministically', () => {
  // A held transaction has inserted the keyed product and not committed: the call's key lookup sees nothing, its own
  // INSERT waits on UNIQUE(idempotency_key), and fails once the holder commits. Only the lost-race path can answer.
  const HELD = { ...KEYBOARD, idempotencyKey: PRODUCT_KEY, requestHash: KEYBOARD_HASH } as const;

  it('replays the committed product (replayed true) when the request is the same, and writes nothing of its own', async () => {
    // Act
    const [result] = await raceBehindUncommittedProduct(HELD, 1, () => [
      createProduct(deps, { ...KEYBOARD, idempotencyKey: PRODUCT_KEY }),
    ]);

    // Assert
    const rows = await productRows();
    expect(rows).toEqual([{ id: 1, ...KEYBOARD, createdAt: expect.any(Date), updatedAt: expect.any(Date) }]);
    expect(result).toEqual({ status: 'fulfilled', value: { product: rows[0], replayed: true } });
    expect(await storedKeys()).toEqual([{ id: 1, idempotencyKey: PRODUCT_KEY, requestHash: KEYBOARD_HASH }]);
    expect(await outboxRows()).toEqual([]);
  });

  it('fails with IdempotencyConflictError when the same key carries another body, and writes nothing', async () => {
    // Act
    const [result] = await raceBehindUncommittedProduct(HELD, 1, () => [
      createProduct(deps, { name: 'Mouse', priceMinor: KEYBOARD.priceMinor, idempotencyKey: PRODUCT_KEY }),
    ]);

    // Assert
    expect(result).toEqual({ status: 'rejected', reason: expect.any(IdempotencyConflictError) });
    expect(await storedKeys()).toEqual([{ id: 1, idempotencyKey: PRODUCT_KEY, requestHash: KEYBOARD_HASH }]);
    expect(await outboxRows()).toEqual([]);
  });
});

describe('createProduct: key length bounds', () => {
  it('takes a 1-character key (the lower bound): stores it, then replays under it', async () => {
    // Act
    const created = await createProduct(deps, { ...KEYBOARD, idempotencyKey: SHORTEST_KEY });
    const replay = await createProduct(deps, { ...KEYBOARD, idempotencyKey: SHORTEST_KEY });

    // Assert
    const rows = await productRows();
    expect([created, replay]).toEqual([
      { product: rows[0], replayed: false },
      { product: rows[0], replayed: true },
    ]);
    expect(await storedKeys()).toEqual([{ id: 1, idempotencyKey: SHORTEST_KEY, requestHash: KEYBOARD_HASH }]);
  });
});
