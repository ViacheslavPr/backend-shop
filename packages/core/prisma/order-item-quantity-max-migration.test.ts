import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_ORDER_QUANTITY } from '@orders/contracts';
import { orderReadRepository } from '../src/modules/orders/repositories/order-read/index.ts';
import type { Order } from '../src/modules/orders/entities/order/index.ts';
import type { Tx } from '../src/platform/db/types.ts';
import { testPrisma, toDbErrorInfo, truncateAll } from '../src/testing/db/index.ts';
import type { DbErrorInfo } from '../src/testing/db/index.ts';
import { IDEMPOTENCY_KEY } from '../src/testing/order-helpers/index.ts';
import { rejectionOf } from '../src/testing/rejection-of/index.ts';
import { ANNA, FIXTURE_PASSWORD_HASH } from '../src/testing/users/index.ts';

// ---------------------------------------------------------------------------
// Migrations of order_items_quantity_max_check (F1):
//   20261212190000_order_item_quantity_max          adds the CHECK, NOT VALID;
//   20261213120000_order_item_quantity_max_not_valid brings a database that applied the first, validated
//                                                    version of that file to the same NOT VALID state.
// A database may already hold a line above MAX_ORDER_QUANTITY (written before the limit). The migrations must
// apply anyway, that order must stay readable, and every new or changed line must obey the limit.
// Each scenario runs in one transaction that is rolled back, so the test database keeps its own constraint.
// ---------------------------------------------------------------------------

const ADD_MIGRATION = '20261212190000_order_item_quantity_max';
const RESYNC_MIGRATION = '20261213120000_order_item_quantity_max_not_valid';

/** A legacy quantity well above the limit, as an order placed before F1 could have stored. */
const LEGACY_QUANTITY = MAX_ORDER_QUANTITY * 3;
const UNIT_PRICE_MINOR = 7;
const CHANGED_PRICE_MINOR = 8;
const NOT_VALID_DEFINITION = `CHECK ((quantity <= ${String(MAX_ORDER_QUANTITY)})) NOT VALID`;
const VIOLATION: DbErrorInfo = {
  prismaCode: 'P2010',
  kind: 'postgres',
  pgCode: '23514',
  constraint: undefined,
  pgMessage: 'new row for relation "order_items" violates check constraint "order_items_quantity_max_check"',
};

interface ConstraintState {
  readonly oid: number;
  readonly definition: string;
  readonly validated: boolean;
}

interface TableCounts {
  readonly users: bigint;
  readonly products: bigint;
  readonly orders: bigint;
  readonly items: bigint;
}

interface LegacyOutcome {
  readonly productId: number;
  readonly legacyOrder: Order | null;
  readonly constraint: Omit<ConstraintState, 'oid'>[];
  readonly overLimitInsert: DbErrorInfo;
  readonly legacyUpdate: DbErrorInfo;
  readonly atLimitQuantity: number | undefined;
}

class RollBack extends Error {}

/**
 * The statements of a migration file, comments dropped, in order (raw queries take one statement each).
 * A plain split on `;`: enough for these files, which have no `;` inside strings and no trailing comments.
 */
function migrationStatements(name: string): string[] {
  const sql = readFileSync(new URL(`./migrations/${name}/migration.sql`, import.meta.url), 'utf8');
  return sql
    .split('\n')
    .filter((line) => !line.startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

async function applyMigration(tx: Tx, name: string): Promise<void> {
  for (const statement of migrationStatements(name)) {
    await tx.$executeRawUnsafe(statement);
  }
}

async function constraintState(db: Tx): Promise<ConstraintState[]> {
  return db.$queryRaw<ConstraintState[]>`
    SELECT oid::int AS oid, pg_get_constraintdef(oid) AS definition, convalidated AS validated
    FROM pg_constraint WHERE conname = 'order_items_quantity_max_check'`;
}

async function tableCounts(): Promise<TableCounts[]> {
  return testPrisma.$queryRaw<TableCounts[]>`
    SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM products) AS products,
           (SELECT count(*) FROM orders) AS orders, (SELECT count(*) FROM order_items) AS items`;
}

/** Runs `work` in a transaction that is always rolled back; returns how it ended and what `work` returned. */
async function inRolledBackTransaction<T>(
  work: (tx: Tx) => Promise<T>,
): Promise<{ ended: unknown; result: T | undefined }> {
  let result: T | undefined;
  const ended = await rejectionOf(
    testPrisma.$transaction(async (tx) => {
      result = await work(tx);
      throw new RollBack();
    }),
  );
  return { ended, result };
}

/** Error info of a statement run behind a savepoint, so the transaction goes on after it fails. */
async function failureBehindSavepoint(tx: Tx, statement: Promise<unknown>): Promise<DbErrorInfo> {
  await tx.$executeRawUnsafe('SAVEPOINT attempt');
  const error = toDbErrorInfo(await rejectionOf(statement));
  await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT attempt');
  return error;
}

async function insertOrder(tx: Tx, userId: number, idempotencyKey: string): Promise<number> {
  const [order] = await tx.$queryRaw<{ id: number }[]>`
    INSERT INTO orders (user_id, updated_at, idempotency_key, request_hash)
    VALUES (${userId}, now(), ${idempotencyKey}, ${`hash-${idempotencyKey}`}) RETURNING id`;
  return order?.id ?? 0;
}

/** The state before F1: no limit, and one order with a line above it. */
async function arrangeLegacyLine(tx: Tx): Promise<{ userId: number; productId: number; orderId: number }> {
  await tx.$executeRawUnsafe('ALTER TABLE order_items DROP CONSTRAINT order_items_quantity_max_check');
  const [user] = await tx.$queryRaw<{ id: number }[]>`
    INSERT INTO users (email, name, password_hash) VALUES (${ANNA.email}, ${ANNA.name}, ${FIXTURE_PASSWORD_HASH}) RETURNING id`;
  const [product] = await tx.$queryRaw<{ id: number }[]>`
    INSERT INTO products (name, price_minor, updated_at) VALUES ('Legacy', ${UNIT_PRICE_MINOR}, now()) RETURNING id`;
  const userId = user?.id ?? 0;
  const productId = product?.id ?? 0;
  const orderId = await insertOrder(tx, userId, IDEMPOTENCY_KEY);
  await tx.$executeRaw`
    INSERT INTO order_items (order_id, product_id, quantity, unit_price_minor)
    VALUES (${orderId}, ${productId}, ${LEGACY_QUANTITY}, ${UNIT_PRICE_MINOR})`;
  return { userId, productId, orderId };
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('order_items_quantity_max_check migrations on a database with a legacy line above the limit', () => {
  it('both apply, the legacy order stays readable, new and changed lines obey the limit; nothing is left behind', async () => {
    // Arrange
    const [before] = await constraintState(testPrisma);

    // Act: the legacy state, then both migration files in deploy order.
    const { ended, result } = await inRolledBackTransaction(async (tx): Promise<LegacyOutcome> => {
      const { userId, productId, orderId } = await arrangeLegacyLine(tx);
      await applyMigration(tx, ADD_MIGRATION);
      await applyMigration(tx, RESYNC_MIGRATION);

      const legacyOrder = await orderReadRepository.findById(tx, orderId);
      const constraint = (await constraintState(tx)).map(({ definition, validated }) => ({ definition, validated }));
      const secondId = await insertOrder(tx, userId, 'second-key');
      const overLimitInsert = await failureBehindSavepoint(
        tx,
        tx.$executeRaw`
          INSERT INTO order_items (order_id, product_id, quantity, unit_price_minor)
          VALUES (${secondId}, ${productId}, ${MAX_ORDER_QUANTITY + 1}, ${UNIT_PRICE_MINOR})`,
      );
      const legacyUpdate = await failureBehindSavepoint(
        tx,
        tx.$executeRaw`UPDATE order_items SET unit_price_minor = ${CHANGED_PRICE_MINOR} WHERE order_id = ${orderId}`,
      );
      const [atLimit] = await tx.$queryRaw<{ quantity: number }[]>`
        INSERT INTO order_items (order_id, product_id, quantity, unit_price_minor)
        VALUES (${secondId}, ${productId}, ${MAX_ORDER_QUANTITY}, ${UNIT_PRICE_MINOR}) RETURNING quantity`;
      return { productId, legacyOrder, constraint, overLimitInsert, legacyUpdate, atLimitQuantity: atLimit?.quantity };
    });

    // Assert: the scenario ran to its end and was rolled back.
    expect(ended).toBeInstanceOf(RollBack);
    expect(result?.legacyOrder?.items).toEqual([
      { productId: result?.productId, quantity: LEGACY_QUANTITY, unitPriceMinor: UNIT_PRICE_MINOR },
    ]);
    expect(result?.legacyOrder?.totalMinor).toBe(LEGACY_QUANTITY * UNIT_PRICE_MINOR);
    expect(result?.constraint).toEqual([{ definition: NOT_VALID_DEFINITION, validated: false }]);
    expect(result?.overLimitInsert).toEqual(VIOLATION);
    expect(result?.legacyUpdate).toEqual(VIOLATION);
    expect(result?.atLimitQuantity).toBe(MAX_ORDER_QUANTITY);
    // The test database still has its own constraint (same oid: a commit of the drop/re-add would change it) and
    // no rows from the scenario (checked before any truncate).
    expect(await constraintState(testPrisma)).toEqual([before]);
    expect(await tableCounts()).toEqual([{ users: 0n, products: 0n, orders: 0n, items: 0n }]);
  });
});

describe('20261213120000_order_item_quantity_max_not_valid', () => {
  it('turns the validated constraint of the first F1 version into NOT VALID', async () => {
    // Act
    const { ended, result } = await inRolledBackTransaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE order_items DROP CONSTRAINT order_items_quantity_max_check');
      await tx.$executeRawUnsafe(
        `ALTER TABLE order_items ADD CONSTRAINT order_items_quantity_max_check CHECK (quantity <= ${String(MAX_ORDER_QUANTITY)})`,
      );
      const validatedBefore = (await constraintState(tx)).map(({ validated }) => validated);
      await applyMigration(tx, RESYNC_MIGRATION);
      const after = (await constraintState(tx)).map(({ definition, validated }) => ({ definition, validated }));
      return { validatedBefore, after };
    });

    // Assert
    expect(ended).toBeInstanceOf(RollBack);
    expect(result).toEqual({
      validatedBefore: [true],
      after: [{ definition: NOT_VALID_DEFINITION, validated: false }],
    });
  });

  it('is idempotent on a database that applied the NOT VALID version', async () => {
    // Act
    const { ended, result } = await inRolledBackTransaction(async (tx) => {
      await applyMigration(tx, RESYNC_MIGRATION);
      await applyMigration(tx, RESYNC_MIGRATION);
      return (await constraintState(tx)).map(({ definition, validated }) => ({ definition, validated }));
    });

    // Assert
    expect(ended).toBeInstanceOf(RollBack);
    expect(result).toEqual([{ definition: NOT_VALID_DEFINITION, validated: false }]);
  });
});
