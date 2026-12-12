import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_PASSWORD_HASH, rejectionOf, testPrisma, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import { CreateOrderRequest, EVENT_TYPES, MAX_ORDER_QUANTITY, OrderStatus } from '@orders/contracts';

// Contracts are the single source of truth for statuses, event types and the order quantity limit; these tests pin them to
// the physical schema of orders_test (pg_catalog), so a migration and the contracts cannot drift apart.

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

async function outboxTypes(): Promise<string[]> {
  const rows = await testPrisma.$queryRaw<{ type: string }[]>`SELECT type FROM outbox_events ORDER BY type`;
  return rows.map((row) => row.type);
}

describe('OrderStatus <-> pg enum order_status', () => {
  it('OrderStatus.options equals the labels of enum order_status in declaration order', async () => {
    // Arrange / Act
    const rows = await testPrisma.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel::text AS label
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typname = 'order_status' AND n.nspname = 'public'
      ORDER BY e.enumsortorder`;

    // Assert
    expect(rows.map((row) => row.label)).toEqual([...OrderStatus.options]);
  });
});

describe('EVENT_TYPES <-> CHECK outbox_events_type_check', () => {
  it('EVENT_TYPES equals the string literals of the CHECK constraint definition', async () => {
    // Arrange / Act
    const rows = await testPrisma.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
      JOIN pg_class r ON r.oid = c.conrelid
      WHERE c.conname = 'outbox_events_type_check' AND r.relname = 'outbox_events' AND c.contype = 'c'`;
    const literalsPerConstraint = rows.map((row) =>
      [...row.def.matchAll(/'([^']*)'::text/g)].map((match) => match[1]).sort(),
    );

    // Assert: exactly one such constraint, listing exactly the contract's event types
    expect(literalsPerConstraint).toEqual([[...EVENT_TYPES].sort()]);
  });

  it('the database accepts an outbox row for every EVENT_TYPES value', async () => {
    // Act
    for (const type of EVENT_TYPES) {
      await testPrisma.outboxEvent.create({ data: { type, payload: {} } });
    }

    // Assert
    expect(await outboxTypes()).toEqual([...EVENT_TYPES].sort());
  });

  it('the database rejects a type outside EVENT_TYPES with outbox_events_type_check and writes nothing', async () => {
    // Arrange
    const unknownType = 'order.deleted';

    // Act
    const error = await rejectionOf(testPrisma.outboxEvent.create({ data: { type: unknownType, payload: {} } }));

    // Assert
    expect(toDbErrorInfo(error)).toEqual({
      prismaCode: 'P2039',
      kind: 'postgres',
      pgCode: '23514',
      constraint: undefined,
      pgMessage: 'new row for relation "outbox_events" violates check constraint "outbox_events_type_check"',
    });
    expect(await outboxTypes()).toEqual([]);
  });
});

describe('MAX_ORDER_QUANTITY <-> CHECK order_items_quantity_max_check', () => {
  /** One user, one product, one order without items; returns the ids an order_items row needs. */
  async function arrangeOrder(): Promise<{ orderId: number; productId: number }> {
    const user = await testPrisma.user.create({
      data: { email: 'seam@example.com', name: 'Seam', passwordHash: FIXTURE_PASSWORD_HASH },
    });
    const product = await testPrisma.product.create({ data: { name: 'Seam product', priceMinor: 100 } });
    const order = await testPrisma.order.create({
      data: { userId: user.id, idempotencyKey: 'seam-key', requestHash: 'seam-hash' },
    });
    return { orderId: order.id, productId: product.id };
  }

  async function itemQuantities(): Promise<number[]> {
    const rows = await testPrisma.orderItem.findMany({ select: { quantity: true }, orderBy: { productId: 'asc' } });
    return rows.map((row) => row.quantity);
  }

  it('MAX_ORDER_QUANTITY equals the bound of the CHECK constraint definition', async () => {
    // Arrange / Act
    const rows = await testPrisma.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
      JOIN pg_class r ON r.oid = c.conrelid
      WHERE c.conname = 'order_items_quantity_max_check' AND r.relname = 'order_items' AND c.contype = 'c'`;
    const boundPerConstraint = rows.map((row) => /^CHECK \(\(quantity <= (\d+)\)\)$/.exec(row.def)?.[1]);

    // Assert: exactly one such constraint, of the form quantity <= N, with N = the contract limit
    expect(boundPerConstraint).toEqual([String(MAX_ORDER_QUANTITY)]);
  });

  it('a line at MAX_ORDER_QUANTITY passes both the contract and the database', async () => {
    // Arrange
    const { orderId, productId } = await arrangeOrder();

    // Act
    const parsed = CreateOrderRequest.safeParse({ items: [{ productId, quantity: MAX_ORDER_QUANTITY }] });
    await testPrisma.orderItem.create({ data: { orderId, productId, quantity: MAX_ORDER_QUANTITY, unitPriceMinor: 100 } });

    // Assert
    expect(parsed.success).toBe(true);
    expect(await itemQuantities()).toEqual([MAX_ORDER_QUANTITY]);
  });

  it('a line at MAX_ORDER_QUANTITY + 1 fails the contract and the database (order_items_quantity_max_check), nothing written', async () => {
    // Arrange
    const { orderId, productId } = await arrangeOrder();

    // Act
    const parsed = CreateOrderRequest.safeParse({ items: [{ productId, quantity: MAX_ORDER_QUANTITY + 1 }] });
    const error = await rejectionOf(
      testPrisma.orderItem.create({ data: { orderId, productId, quantity: MAX_ORDER_QUANTITY + 1, unitPriceMinor: 100 } }),
    );

    // Assert
    expect(parsed.error?.issues.map((issue) => ({ code: issue.code, path: issue.path }))).toEqual([
      { code: 'too_big', path: ['items', 0, 'quantity'] },
    ]);
    expect(toDbErrorInfo(error)).toEqual({
      prismaCode: 'P2039',
      kind: 'postgres',
      pgCode: '23514',
      constraint: undefined,
      pgMessage: 'new row for relation "order_items" violates check constraint "order_items_quantity_max_check"',
    });
    expect(await itemQuantities()).toEqual([]);
  });
});
