import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { computeOrderRequestHash } from '../../../../index.ts';
import { seed } from '../../../../../prisma/seed.ts';
import { testPrisma, truncateAll } from '../../../../testing/db/index.ts';

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

/**
 * Canonical request hash (ledger ruling, shared by seed and business-logic createOrder): SHA-256, lowercase hex,
 * of JSON.stringify([{productId, quantity}]) sorted by productId ascending. Values = the seed's request hashes.
 */
const SEED_ORDER_HASHES = [
  {
    label: 'seed order 1: keyboard×1, mouse×2',
    items: [
      { productId: 1, quantity: 1 },
      { productId: 2, quantity: 2 },
    ],
    hash: '72c55504314a2749d182df3b68e21ab2b9bdb9a144e3a68deb780c259e59f1d5',
  },
  {
    label: 'seed order 2: monitor×1',
    items: [{ productId: 3, quantity: 1 }],
    hash: '225c7ce742c6607ad567bb2bac994b718e3b691cb9d19f160ba7f74733d92167',
  },
  {
    label: 'seed order 3: mouse×1, monitor×2',
    items: [
      { productId: 2, quantity: 1 },
      { productId: 3, quantity: 2 },
    ],
    hash: 'cf7107f0849b49931ddf3f0084cdf70473eea9c88cdc9c49679bf5b435c76446',
  },
] as const;

describe('computeOrderRequestHash (public export of @orders/core)', () => {
  it('takes readonly {productId, quantity} items and returns a string', () => {
    expectTypeOf(computeOrderRequestHash)
      .parameter(0)
      .toEqualTypeOf<readonly { readonly productId: number; readonly quantity: number }[]>();
    expectTypeOf(computeOrderRequestHash).returns.toEqualTypeOf<string>();
  });

  it.each(SEED_ORDER_HASHES)('$label → the canonical SHA-256 hex', ({ items, hash }) => {
    // Act
    const actual = computeOrderRequestHash(items);

    // Assert
    expect(actual).toBe(hash);
    expect(actual).toBe(createHash('sha256').update(JSON.stringify(items), 'utf8').digest('hex'));
  });

  it('does not depend on the order of items (sorted by productId before hashing)', () => {
    // Act
    const hash = computeOrderRequestHash([
      { productId: 3, quantity: 2 },
      { productId: 2, quantity: 1 },
    ]);

    // Assert
    expect(hash).toBe('cf7107f0849b49931ddf3f0084cdf70473eea9c88cdc9c49679bf5b435c76446');
  });

  it('hashes only productId and quantity: extra fields (e.g. unitPriceMinor) and key order do not matter', () => {
    // Arrange
    const priced = [
      { unitPriceMinor: 199000, quantity: 2, productId: 2 },
      { unitPriceMinor: 499000, quantity: 1, productId: 1 },
    ];

    // Act
    const hash = computeOrderRequestHash(priced);

    // Assert
    expect(hash).toBe('72c55504314a2749d182df3b68e21ab2b9bdb9a144e3a68deb780c259e59f1d5');
  });

  it('sorts numerically, not lexicographically (productId 10 after 9)', () => {
    // Act
    const hash = computeOrderRequestHash([
      { productId: 10, quantity: 1 },
      { productId: 9, quantity: 1 },
    ]);

    // Assert
    expect(hash).toBe(
      createHash('sha256').update('[{"productId":9,"quantity":1},{"productId":10,"quantity":1}]', 'utf8').digest('hex'),
    );
  });

  it('distinguishes different quantities of the same products', () => {
    // Act
    const one = computeOrderRequestHash([{ productId: 1, quantity: 1 }]);
    const two = computeOrderRequestHash([{ productId: 1, quantity: 2 }]);

    // Assert
    expect(one).not.toBe(two);
  });

  it('seed stores exactly computeOrderRequestHash of each seeded order items (one source of truth)', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    const rows = await testPrisma.order.findMany({
      orderBy: { id: 'asc' },
      include: { items: { orderBy: { productId: 'asc' } } },
    });
    expect(rows.map(({ requestHash }) => requestHash)).toEqual(SEED_ORDER_HASHES.map(({ hash }) => hash));
    expect(rows.map(({ items }) => computeOrderRequestHash(items))).toEqual(rows.map(({ requestHash }) => requestHash));
  });
});
