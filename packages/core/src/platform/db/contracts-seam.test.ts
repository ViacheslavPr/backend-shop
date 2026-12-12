import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { captureRejection, testPrisma, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import { EVENT_TYPES, OrderStatus } from '../../../../contracts/src/index.ts';

// Contracts are the single source of truth for statuses and event types; these tests pin them to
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
    const error = await captureRejection(testPrisma.outboxEvent.create({ data: { type: unknownType, payload: {} } }));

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
