import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { INT4_MAX, MAX_ORDER_QUANTITY } from '@orders/contracts';
import { createPrismaClient, OrderStatus } from '../src/index.ts';
import { testDatabaseUrl, testPrisma, truncateAll } from '../src/testing/db/index.ts';
import type {
  ItemRow,
  ColumnRow,
  ConstraintColumnsRow,
  ForeignKeyRow,
  DefinitionRow,
  IndexNameDefinitionRow,
  ProductKeyRow,
  SeededProductRow,
  UserIdentityRow,
} from '../src/testing/types.ts';
import {
  captureDbError,
  checkViolation,
  foreignKeyViolation,
  restrictViolation,
  runNode,
  runPrismaCli,
  uniqueViolation,
} from '../src/testing/db/schema-helpers/index.ts';
import { newOrderKeys } from '../src/testing/order-helpers/index.ts';
import { CLOCK_SLACK_MS } from '../src/testing/timeouts/index.ts';
import { ANNA, BORIS, FIXTURE_PASSWORD_HASH } from '../src/testing/users/index.ts';

// The product name most cases insert.
const MOUSE = 'Mouse';

/** Long enough for now() to move past the timestamp the row was created with. */
const TIMESTAMP_STEP_MS = 50;

// ---------------------------------------------------------------------------
// Arrange helpers (real rows through the real client, no mocks)
// ---------------------------------------------------------------------------

interface SchemaHistoryRow {
  readonly orderId: number;
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
}

/** Labels of the PostgreSQL enum order_status in declaration order (pg_catalog, not Prisma). */
async function readOrderStatusEnumLabels(): Promise<string[]> {
  const rows = await testPrisma.$queryRaw<{ label: string }[]>`
    SELECT e.enumlabel::text AS label
    FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'order_status'
    ORDER BY e.enumsortorder`;
  return rows.map((row) => row.label);
}

/** users.password_hash is plain text to the database; hashing is business-logic's job. */

async function createUser(email: string = ANNA.email, name: string = ANNA.name): Promise<UserIdentityRow> {
  return testPrisma.user.create({
    data: { email, name, passwordHash: FIXTURE_PASSWORD_HASH },
    select: { id: true, email: true, name: true },
  });
}

async function createProduct(name: string, priceMinor: number): Promise<SeededProductRow> {
  return testPrisma.product.create({
    data: { name, priceMinor },
    select: { id: true, name: true, priceMinor: true },
  });
}

async function createOrderId(userId: number): Promise<number> {
  const order = await testPrisma.order.create({ data: { userId, ...newOrderKeys() }, select: { id: true } });
  return order.id;
}

async function readUsers(): Promise<UserIdentityRow[]> {
  return testPrisma.user.findMany({ select: { id: true, email: true, name: true }, orderBy: { id: 'asc' } });
}

async function readProducts(): Promise<SeededProductRow[]> {
  return testPrisma.product.findMany({ select: { id: true, name: true, priceMinor: true }, orderBy: { id: 'asc' } });
}

async function readOrders(): Promise<{ id: number; userId: number; status: OrderStatus }[]> {
  return testPrisma.order.findMany({ select: { id: true, userId: true, status: true }, orderBy: { id: 'asc' } });
}

async function readItems(): Promise<ItemRow[]> {
  return testPrisma.orderItem.findMany({
    select: { orderId: true, productId: true, quantity: true, unitPriceMinor: true },
    orderBy: [{ orderId: 'asc' }, { productId: 'asc' }],
  });
}

async function readHistory(): Promise<SchemaHistoryRow[]> {
  return testPrisma.orderStatusHistory.findMany({
    select: { orderId: true, fromStatus: true, toStatus: true },
    orderBy: { id: 'asc' },
  });
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

// ---------------------------------------------------------------------------

describe('order_items composite key', () => {
  it('rejects the same product twice in one order', async () => {
    // Arrange
    const user = await createUser();
    const product = await createProduct('Keyboard', 499000);
    const orderId = await createOrderId(user.id);
    await testPrisma.orderItem.create({
      data: { orderId, productId: product.id, quantity: 2, unitPriceMinor: 499000 },
    });

    // Act
    const error = await captureDbError(
      testPrisma.orderItem.create({ data: { orderId, productId: product.id, quantity: 5, unitPriceMinor: 1 } }),
    );

    // Assert
    expect(error).toEqual(uniqueViolation('order_items_pkey'));
    expect(await readItems()).toEqual([{ orderId, productId: product.id, quantity: 2, unitPriceMinor: 499000 }]);
  });

  it('allows the same product in different orders', async () => {
    // Arrange
    const user = await createUser();
    const product = await createProduct(MOUSE, 199000);
    const firstOrderId = await createOrderId(user.id);
    const secondOrderId = await createOrderId(user.id);

    // Act
    await testPrisma.orderItem.create({
      data: { orderId: firstOrderId, productId: product.id, quantity: 1, unitPriceMinor: 199000 },
    });
    await testPrisma.orderItem.create({
      data: { orderId: secondOrderId, productId: product.id, quantity: 3, unitPriceMinor: 249000 },
    });

    // Assert
    expect(await readItems()).toEqual([
      { orderId: firstOrderId, productId: product.id, quantity: 1, unitPriceMinor: 199000 },
      { orderId: secondOrderId, productId: product.id, quantity: 3, unitPriceMinor: 249000 },
    ]);
  });

  it('allows different products in one order', async () => {
    // Arrange
    const user = await createUser();
    const keyboard = await createProduct('Keyboard', 499000);
    const mouse = await createProduct(MOUSE, 199000);
    const orderId = await createOrderId(user.id);

    // Act
    await testPrisma.orderItem.create({
      data: { orderId, productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
    });
    await testPrisma.orderItem.create({ data: { orderId, productId: mouse.id, quantity: 2, unitPriceMinor: 199000 } });

    // Assert
    expect(await readItems()).toEqual([
      { orderId, productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
      { orderId, productId: mouse.id, quantity: 2, unitPriceMinor: 199000 },
    ]);
  });
});

// ---------------------------------------------------------------------------

describe('CHECK constraints', () => {
  describe('order_items on insert', () => {
    it.each([
      { quantity: 0, unitPriceMinor: 1000, constraint: 'order_items_quantity_check' },
      { quantity: -1, unitPriceMinor: 1000, constraint: 'order_items_quantity_check' },
      { quantity: MAX_ORDER_QUANTITY + 1, unitPriceMinor: 1000, constraint: 'order_items_quantity_max_check' },
      { quantity: INT4_MAX, unitPriceMinor: 1000, constraint: 'order_items_quantity_max_check' },
      { quantity: 1, unitPriceMinor: -1, constraint: 'order_items_unit_price_minor_check' },
    ])(
      'rejects quantity=$quantity unitPriceMinor=$unitPriceMinor with $constraint',
      async ({ quantity, unitPriceMinor, constraint }) => {
        // Arrange
        const user = await createUser();
        const product = await createProduct('Keyboard', 499000);
        const orderId = await createOrderId(user.id);

        // Act
        const error = await captureDbError(
          testPrisma.orderItem.create({ data: { orderId, productId: product.id, quantity, unitPriceMinor } }),
        );

        // Assert
        expect(error).toEqual(checkViolation('order_items', constraint));
        expect(await readItems()).toEqual([]);
        expect(await readOrders()).toEqual([{ id: orderId, userId: user.id, status: OrderStatus.CREATED }]);
      },
    );

    it.each([
      { quantity: 1, unitPriceMinor: 0 },
      { quantity: MAX_ORDER_QUANTITY, unitPriceMinor: INT4_MAX },
    ])('accepts boundary quantity=$quantity unitPriceMinor=$unitPriceMinor', async ({ quantity, unitPriceMinor }) => {
      // Arrange
      const user = await createUser();
      const product = await createProduct('Keyboard', 499000);
      const orderId = await createOrderId(user.id);

      // Act
      await testPrisma.orderItem.create({ data: { orderId, productId: product.id, quantity, unitPriceMinor } });

      // Assert
      expect(await readItems()).toEqual([{ orderId, productId: product.id, quantity, unitPriceMinor }]);
    });
  });

  describe('order_items on update', () => {
    it.each([
      { change: { quantity: 0 }, constraint: 'order_items_quantity_check' },
      { change: { quantity: -1 }, constraint: 'order_items_quantity_check' },
      { change: { quantity: MAX_ORDER_QUANTITY + 1 }, constraint: 'order_items_quantity_max_check' },
      { change: { unitPriceMinor: -1 }, constraint: 'order_items_unit_price_minor_check' },
    ])('rejects update to $change and keeps the original row', async ({ change, constraint }) => {
      // Arrange
      const user = await createUser();
      const product = await createProduct(MOUSE, 199000);
      const orderId = await createOrderId(user.id);
      await testPrisma.orderItem.create({ data: { orderId, productId: product.id, quantity: 3, unitPriceMinor: 500 } });

      // Act
      const error = await captureDbError(
        testPrisma.orderItem.update({
          where: { orderId_productId: { orderId, productId: product.id } },
          data: change,
        }),
      );

      // Assert
      expect(error).toEqual(checkViolation('order_items', constraint));
      expect(await readItems()).toEqual([{ orderId, productId: product.id, quantity: 3, unitPriceMinor: 500 }]);
    });

    it.each([
      { change: { quantity: 1 }, expected: { quantity: 1, unitPriceMinor: 500 } },
      { change: { quantity: MAX_ORDER_QUANTITY }, expected: { quantity: MAX_ORDER_QUANTITY, unitPriceMinor: 500 } },
      { change: { unitPriceMinor: 0 }, expected: { quantity: 3, unitPriceMinor: 0 } },
    ])('accepts boundary update to $change', async ({ change, expected }) => {
      // Arrange
      const user = await createUser();
      const product = await createProduct(MOUSE, 199000);
      const orderId = await createOrderId(user.id);
      await testPrisma.orderItem.create({ data: { orderId, productId: product.id, quantity: 3, unitPriceMinor: 500 } });

      // Act
      await testPrisma.orderItem.update({
        where: { orderId_productId: { orderId, productId: product.id } },
        data: change,
      });

      // Assert
      expect(await readItems()).toEqual([{ orderId, productId: product.id, ...expected }]);
    });
  });

  describe('products.price_minor', () => {
    it('rejects price -1 on insert with products_price_minor_check', async () => {
      // Act
      const error = await captureDbError(testPrisma.product.create({ data: { name: MOUSE, priceMinor: -1 } }));

      // Assert
      expect(error).toEqual(checkViolation('products', 'products_price_minor_check'));
      expect(await readProducts()).toEqual([]);
    });

    it.each([0, INT4_MAX])('accepts boundary price %i on insert', async (priceMinor) => {
      // Act
      const created = await createProduct(MOUSE, priceMinor);

      // Assert
      expect(await readProducts()).toEqual([{ id: created.id, name: MOUSE, priceMinor }]);
    });

    it('rejects update to price -1 and keeps the original price', async () => {
      // Arrange
      const product = await createProduct(MOUSE, 100);

      // Act
      const error = await captureDbError(
        testPrisma.product.update({ where: { id: product.id }, data: { priceMinor: -1 } }),
      );

      // Assert
      expect(error).toEqual(checkViolation('products', 'products_price_minor_check'));
      expect(await readProducts()).toEqual([{ id: product.id, name: MOUSE, priceMinor: 100 }]);
    });

    it('accepts update to boundary price 0', async () => {
      // Arrange
      const product = await createProduct(MOUSE, 100);

      // Act
      await testPrisma.product.update({ where: { id: product.id }, data: { priceMinor: 0 } });

      // Assert
      expect(await readProducts()).toEqual([{ id: product.id, name: MOUSE, priceMinor: 0 }]);
    });

    it('PostgreSQL accepts int4 max 2147483647 via raw SQL', async () => {
      // Act
      const inserted = await testPrisma.$executeRaw`
        INSERT INTO products (name, price_minor, updated_at) VALUES ('Server', ${INT4_MAX}, now())`;

      // Assert
      expect(inserted).toBe(1);
      expect(await readProducts()).toEqual([{ id: 1, name: 'Server', priceMinor: INT4_MAX }]);
    });

    it('PostgreSQL rejects 2147483648 (int4 overflow) via raw SQL with SQLSTATE 22003', async () => {
      // Act
      const error = await captureDbError(
        testPrisma.$executeRaw`
          INSERT INTO products (name, price_minor, updated_at) VALUES ('Server', ${INT4_MAX + 1}, now())`,
      );

      // Assert
      expect(error).toEqual({
        prismaCode: 'P2010',
        kind: 'ValueOutOfRange',
        pgCode: '22003',
        constraint: undefined,
        pgMessage: `value "${INT4_MAX + 1}" is out of range for type integer`,
      });
      expect(await readProducts()).toEqual([]);
    });
  });

  describe('products idempotency_key / request_hash (POST /products Idempotency-Key)', () => {
    async function insertProduct(key: string | null, hash: string | null): Promise<number> {
      return testPrisma.$executeRaw`
        INSERT INTO products (name, price_minor, updated_at, idempotency_key, request_hash)
        VALUES (${MOUSE}, 100, now(), ${key}, ${hash})`;
    }

    async function readKeys(): Promise<ProductKeyRow[]> {
      return testPrisma.$queryRaw`
        SELECT id, idempotency_key AS "idempotencyKey", request_hash AS "requestHash" FROM products ORDER BY id`;
    }

    it('accepts a product with neither (no header) and one with both, any number without a key', async () => {
      // Act
      await insertProduct(null, null);
      await insertProduct(null, null);
      await insertProduct('key-1', 'hash-1');

      // Assert
      expect(await readKeys()).toEqual([
        { id: 1, idempotencyKey: null, requestHash: null },
        { id: 2, idempotencyKey: null, requestHash: null },
        { id: 3, idempotencyKey: 'key-1', requestHash: 'hash-1' },
      ]);
    });

    it.each([
      ['a key without a hash', 'key-1', null],
      ['a hash without a key', null, 'hash-1'],
    ])('rejects %s with products_idempotency_key_request_hash_check', async (_name, key, hash) => {
      // Act
      const error = await captureDbError(insertProduct(key, hash));

      // Assert
      expect(error).toMatchObject({ pgCode: '23514', constraint: undefined });
      expect(error.pgMessage).toContain('products_idempotency_key_request_hash_check');
      expect(await readKeys()).toEqual([]);
    });

    it('rejects a second product under the same key with products_idempotency_key_key', async () => {
      // Arrange
      await insertProduct('key-1', 'hash-1');

      // Act
      const error = await captureDbError(insertProduct('key-1', 'hash-2'));

      // Assert
      expect(error).toMatchObject({ prismaCode: 'P2010', pgCode: '23505' });
      expect(error.pgMessage).toContain('products_idempotency_key_key');
      expect(await readKeys()).toEqual([{ id: 1, idempotencyKey: 'key-1', requestHash: 'hash-1' }]);
    });
  });

  describe('hand-written CHECK constraints exist in pg_constraint (migration seam)', () => {
    it('stage-1 tables have exactly these CHECK constraints with the spec definitions', async () => {
      // Act
      const rows = await testPrisma.$queryRaw<DefinitionRow[]>`
        SELECT c.conrelid::regclass::text AS "table", c.conname::text AS name,
               pg_get_constraintdef(c.oid) AS definition
        FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.contype = 'c'
          AND c.conrelid::regclass::text IN ('users', 'products', 'orders', 'order_items', 'order_status_history')
        ORDER BY c.conname COLLATE "C"`;

      // Assert
      expect(rows).toEqual([
        { table: 'order_items', name: 'order_items_quantity_check', definition: 'CHECK ((quantity > 0))' },
        {
          table: 'order_items',
          name: 'order_items_quantity_max_check',
          definition: `CHECK ((quantity <= ${String(MAX_ORDER_QUANTITY)})) NOT VALID`,
        },
        {
          table: 'order_items',
          name: 'order_items_unit_price_minor_check',
          definition: 'CHECK ((unit_price_minor >= 0))',
        },
        {
          table: 'products',
          name: 'products_idempotency_key_request_hash_check',
          definition: 'CHECK (((idempotency_key IS NULL) = (request_hash IS NULL)))',
        },
        { table: 'products', name: 'products_price_minor_check', definition: 'CHECK ((price_minor >= 0))' },
      ]);
    });
  });
});

// ---------------------------------------------------------------------------

describe('migrations (seam)', () => {
  const IDEMPOTENCY_KEY_MIGRATION = new URL(
    'migrations/20261213140000_product_idempotency_key/migration.sql',
    import.meta.url,
  );
  const OUTBOX_REQUEST_ID_MIGRATION = new URL(
    'migrations/20261215120000_outbox_request_id/migration.sql',
    import.meta.url,
  );
  const OUTBOX_REQUEST_ID_CHECK_MIGRATION = new URL(
    'migrations/20261215120100_outbox_request_id_check/migration.sql',
    import.meta.url,
  );

  /** The SQL statements of a migration file, comments and blank lines dropped, each trimmed and without its `;`. */
  function statementsOf(file: URL): string[] {
    const sql = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    return sql
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter((statement) => statement !== '');
  }

  // Prisma 7.10 commits each statement of a migration file on its own. One ALTER TABLE is atomic: a lock_timeout
  // leaves nothing half-applied, so `migrate resolve --rolled-back` and a redeploy are always safe.
  it('20261213140000 is one ALTER TABLE (columns and CHECK together) after its SET lock_timeout', () => {
    // Act + Assert
    expect(statementsOf(IDEMPOTENCY_KEY_MIGRATION)).toEqual([
      "SET lock_timeout = '5s'",
      'ALTER TABLE "products" ADD COLUMN "idempotency_key" TEXT, ADD COLUMN "request_hash" TEXT, ADD CONSTRAINT "products_idempotency_key_request_hash_check" CHECK (("idempotency_key" IS NULL) = ("request_hash" IS NULL)) NOT VALID',
    ]);
  });

  it('20261215120000 adds outbox_events.request_id nullable with no default (no rewrite) after its SET lock_timeout', () => {
    // Act + Assert
    expect(statementsOf(OUTBOX_REQUEST_ID_MIGRATION)).toEqual([
      "SET lock_timeout = '5s'",
      'ALTER TABLE "outbox_events" ADD COLUMN "request_id" TEXT',
    ]);
  });

  it('20261215120100 adds the request_id CHECK NOT VALID (no scan under the lock) after its SET lock_timeout', () => {
    // Act + Assert
    expect(statementsOf(OUTBOX_REQUEST_ID_CHECK_MIGRATION)).toEqual([
      "SET lock_timeout = '5s'",
      `ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_request_id_check" CHECK ("request_id" <> '') NOT VALID`,
    ]);
  });

  // A CREATE INDEX CONCURRENTLY that failed leaves its index INVALID: it still costs every write and enforces nothing.
  // An invariant next to the physical index test: a failed CIC in a migration already fails the global setup's
  // migrate deploy, so this guards against an index left behind any other way (a hand-run build, a restored dump).
  it('leaves no INVALID or not-ready index in the database', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<{ index: string }[]>`
      SELECT c.relname::text AS "index"
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND (NOT i.indisvalid OR NOT i.indisready)
      ORDER BY 1`;

    // Assert
    expect(rows).toEqual([]);
  });
});

describe('foreign keys', () => {
  it.each([0, -1, 2, INT4_MAX])('rejects order for non-existent user id %i; orders stay empty', async (userId) => {
    // Arrange
    const existing = await createUser();

    // Act
    const error = await captureDbError(testPrisma.order.create({ data: { userId, ...newOrderKeys() } }));

    // Assert
    expect(error).toEqual(foreignKeyViolation('orders', 'orders_user_id_fkey'));
    expect(await readOrders()).toEqual([]);
    expect(await readUsers()).toEqual([existing]);
  });

  it('rejects item for non-existent product; order_items stay empty', async () => {
    // Arrange
    const user = await createUser();
    const product = await createProduct(MOUSE, 199000);
    const orderId = await createOrderId(user.id);

    // Act
    const error = await captureDbError(
      testPrisma.orderItem.create({ data: { orderId, productId: product.id + 1, quantity: 1, unitPriceMinor: 1 } }),
    );

    // Assert
    expect(error).toEqual(foreignKeyViolation('order_items', 'order_items_product_id_fkey'));
    expect(await readItems()).toEqual([]);
    expect(await readProducts()).toEqual([product]);
  });

  it('rejects item for non-existent order; order_items stay empty', async () => {
    // Arrange
    const user = await createUser();
    const product = await createProduct(MOUSE, 199000);
    const orderId = await createOrderId(user.id);

    // Act
    const error = await captureDbError(
      testPrisma.orderItem.create({
        data: { orderId: orderId + 1, productId: product.id, quantity: 1, unitPriceMinor: 1 },
      }),
    );

    // Assert
    expect(error).toEqual(foreignKeyViolation('order_items', 'order_items_order_id_fkey'));
    expect(await readItems()).toEqual([]);
    expect(await readOrders()).toEqual([{ id: orderId, userId: user.id, status: OrderStatus.CREATED }]);
  });

  it('rejects status history for non-existent order; history stays empty', async () => {
    // Arrange
    const user = await createUser();
    const orderId = await createOrderId(user.id);

    // Act
    const error = await captureDbError(
      testPrisma.orderStatusHistory.create({ data: { orderId: orderId + 1, toStatus: OrderStatus.CREATED } }),
    );

    // Assert
    expect(error).toEqual(foreignKeyViolation('order_status_history', 'order_status_history_order_id_fkey'));
    expect(await readHistory()).toEqual([]);
  });

  it('refuses to delete a product used in an order', async () => {
    // Arrange
    const user = await createUser();
    const product = await createProduct(MOUSE, 199000);
    const orderId = await createOrderId(user.id);
    await testPrisma.orderItem.create({
      data: { orderId, productId: product.id, quantity: 2, unitPriceMinor: 199000 },
    });

    // Act
    const error = await captureDbError(testPrisma.product.delete({ where: { id: product.id } }));

    // Assert
    expect(error).toEqual(restrictViolation('products', 'order_items_product_id_fkey', 'order_items'));
    expect(await readProducts()).toEqual([product]);
    expect(await readItems()).toEqual([{ orderId, productId: product.id, quantity: 2, unitPriceMinor: 199000 }]);
  });

  it('refuses to delete a product referenced by two orders and leaves both intact', async () => {
    // Arrange
    const anna = await createUser(ANNA.email, ANNA.name);
    const boris = await createUser(BORIS.email, BORIS.name);
    const product = await createProduct('Monitor', 2499000);
    const annaOrderId = await createOrderId(anna.id);
    const borisOrderId = await createOrderId(boris.id);
    await testPrisma.orderItem.create({
      data: { orderId: annaOrderId, productId: product.id, quantity: 1, unitPriceMinor: 2499000 },
    });
    await testPrisma.orderItem.create({
      data: { orderId: borisOrderId, productId: product.id, quantity: 2, unitPriceMinor: 2299000 },
    });

    // Act
    const error = await captureDbError(testPrisma.product.delete({ where: { id: product.id } }));

    // Assert
    expect(error).toEqual(restrictViolation('products', 'order_items_product_id_fkey', 'order_items'));
    expect(await readProducts()).toEqual([product]);
    expect(await readOrders()).toEqual([
      { id: annaOrderId, userId: anna.id, status: OrderStatus.CREATED },
      { id: borisOrderId, userId: boris.id, status: OrderStatus.CREATED },
    ]);
    expect(await readItems()).toEqual([
      { orderId: annaOrderId, productId: product.id, quantity: 1, unitPriceMinor: 2499000 },
      { orderId: borisOrderId, productId: product.id, quantity: 2, unitPriceMinor: 2299000 },
    ]);
  });

  it('refuses to delete a user who has orders', async () => {
    // Arrange
    const user = await createUser();
    const firstOrderId = await createOrderId(user.id);
    const secondOrderId = await createOrderId(user.id);

    // Act
    const error = await captureDbError(testPrisma.user.delete({ where: { id: user.id } }));

    // Assert
    expect(error).toEqual(restrictViolation('users', 'orders_user_id_fkey', 'orders'));
    expect(await readUsers()).toEqual([user]);
    expect(await readOrders()).toEqual([
      { id: firstOrderId, userId: user.id, status: OrderStatus.CREATED },
      { id: secondOrderId, userId: user.id, status: OrderStatus.CREATED },
    ]);
  });

  it('allows deleting a product never ordered', async () => {
    // Arrange
    const user = await createUser();
    const ordered = await createProduct(MOUSE, 199000);
    const neverOrdered = await createProduct('Mouse mat', 49000);
    const orderId = await createOrderId(user.id);
    await testPrisma.orderItem.create({
      data: { orderId, productId: ordered.id, quantity: 1, unitPriceMinor: 199000 },
    });

    // Act
    await testPrisma.product.delete({ where: { id: neverOrdered.id } });

    // Assert
    expect(await readProducts()).toEqual([ordered]);
    expect(await readItems()).toEqual([{ orderId, productId: ordered.id, quantity: 1, unitPriceMinor: 199000 }]);
  });

  it('allows deleting a user without orders', async () => {
    // Arrange
    const withOrders = await createUser(ANNA.email, ANNA.name);
    const withoutOrders = await createUser(BORIS.email, BORIS.name);
    const orderId = await createOrderId(withOrders.id);

    // Act
    await testPrisma.user.delete({ where: { id: withoutOrders.id } });

    // Assert
    expect(await readUsers()).toEqual([withOrders]);
    expect(await readOrders()).toEqual([{ id: orderId, userId: withOrders.id, status: OrderStatus.CREATED }]);
  });

  it('deleting an order cascades to items and history, but not to products/users or other orders', async () => {
    // Arrange
    const user = await createUser();
    const keyboard = await createProduct('Keyboard', 499000);
    const mouse = await createProduct(MOUSE, 199000);
    const deletedOrderId = await createOrderId(user.id);
    const keptOrderId = await createOrderId(user.id);
    await testPrisma.orderItem.createMany({
      data: [
        { orderId: deletedOrderId, productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
        { orderId: deletedOrderId, productId: mouse.id, quantity: 2, unitPriceMinor: 199000 },
        { orderId: keptOrderId, productId: mouse.id, quantity: 1, unitPriceMinor: 199000 },
      ],
    });
    await testPrisma.orderStatusHistory.createMany({
      data: [
        { orderId: deletedOrderId, fromStatus: null, toStatus: OrderStatus.CREATED },
        { orderId: deletedOrderId, fromStatus: OrderStatus.CREATED, toStatus: OrderStatus.CONFIRMED },
        { orderId: keptOrderId, fromStatus: null, toStatus: OrderStatus.CREATED },
      ],
    });

    // Act
    await testPrisma.order.delete({ where: { id: deletedOrderId } });

    // Assert
    expect(await readOrders()).toEqual([{ id: keptOrderId, userId: user.id, status: OrderStatus.CREATED }]);
    expect(await readItems()).toEqual([
      { orderId: keptOrderId, productId: mouse.id, quantity: 1, unitPriceMinor: 199000 },
    ]);
    expect(await readHistory()).toEqual([{ orderId: keptOrderId, fromStatus: null, toStatus: OrderStatus.CREATED }]);
    expect(await readProducts()).toEqual([keyboard, mouse]);
    expect(await readUsers()).toEqual([user]);
  });
});

// ---------------------------------------------------------------------------

describe('transactions (no partial writes)', () => {
  it('a failure inside $transaction creating order + history + items leaves no partial rows', async () => {
    // Arrange
    const user = await createUser();
    const keyboard = await createProduct('Keyboard', 499000);
    const mouse = await createProduct(MOUSE, 199000);

    // Act
    const error = await captureDbError(
      testPrisma.$transaction(async (tx) => {
        const order = await tx.order.create({ data: { userId: user.id, ...newOrderKeys() } });
        await tx.orderStatusHistory.create({ data: { orderId: order.id, toStatus: OrderStatus.CREATED } });
        await tx.orderItem.create({
          data: { orderId: order.id, productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
        });
        await tx.orderItem.create({
          data: { orderId: order.id, productId: mouse.id, quantity: 0, unitPriceMinor: 199000 },
        });
      }),
    );

    // Assert
    expect(error).toEqual(checkViolation('order_items', 'order_items_quantity_check'));
    expect(await readOrders()).toEqual([]);
    expect(await readHistory()).toEqual([]);
    expect(await readItems()).toEqual([]);
    expect(await readUsers()).toEqual([user]);
    expect(await readProducts()).toEqual([keyboard, mouse]);
  });

  it('the same $transaction with valid data commits order, history and items together', async () => {
    // Arrange
    const user = await createUser();
    const keyboard = await createProduct('Keyboard', 499000);
    const mouse = await createProduct(MOUSE, 199000);

    // Act
    const orderId = await testPrisma.$transaction(async (tx) => {
      const order = await tx.order.create({ data: { userId: user.id, ...newOrderKeys() } });
      await tx.orderStatusHistory.create({ data: { orderId: order.id, toStatus: OrderStatus.CREATED } });
      await tx.orderItem.create({
        data: { orderId: order.id, productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
      });
      await tx.orderItem.create({
        data: { orderId: order.id, productId: mouse.id, quantity: 1, unitPriceMinor: 199000 },
      });
      return order.id;
    });

    // Assert
    expect(await readOrders()).toEqual([{ id: orderId, userId: user.id, status: OrderStatus.CREATED }]);
    expect(await readHistory()).toEqual([{ orderId, fromStatus: null, toStatus: OrderStatus.CREATED }]);
    expect(await readItems()).toEqual([
      { orderId, productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
      { orderId, productId: mouse.id, quantity: 1, unitPriceMinor: 199000 },
    ]);
  });

  it('a nested create of an order with one invalid item writes neither the order nor any item', async () => {
    // Arrange
    const user = await createUser();
    const keyboard = await createProduct('Keyboard', 499000);
    const mouse = await createProduct(MOUSE, 199000);

    // Act
    const error = await captureDbError(
      testPrisma.order.create({
        data: {
          userId: user.id,
          ...newOrderKeys(),
          items: {
            create: [
              { productId: keyboard.id, quantity: 1, unitPriceMinor: 499000 },
              { productId: mouse.id, quantity: 1, unitPriceMinor: -1 },
            ],
          },
        },
      }),
    );

    // Assert
    expect(error).toEqual(checkViolation('order_items', 'order_items_unit_price_minor_check'));
    expect(await readOrders()).toEqual([]);
    expect(await readItems()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe('defaults and uniqueness', () => {
  it('new order defaults to CREATED; createdAt/updatedAt are set', async () => {
    // Arrange
    const user = await createUser();
    const before = Date.now();

    // Act
    const order = await testPrisma.order.create({ data: { userId: user.id, ...newOrderKeys() } });

    // Assert
    const stored = await testPrisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored.status).toBe(OrderStatus.CREATED);
    expect(Math.abs(stored.createdAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect(Math.abs(stored.updatedAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
  });

  it('createdAt of users/products and changedAt of history default to now()', async () => {
    // Arrange
    const before = Date.now();

    // Act
    const user = await createUser();
    const product = await createProduct(MOUSE, 199000);
    const orderId = await createOrderId(user.id);
    const history = await testPrisma.orderStatusHistory.create({ data: { orderId, toStatus: OrderStatus.CREATED } });

    // Assert
    const storedUser = await testPrisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const storedProduct = await testPrisma.product.findUniqueOrThrow({ where: { id: product.id } });
    const storedHistory = await testPrisma.orderStatusHistory.findUniqueOrThrow({ where: { id: history.id } });
    expect(Math.abs(storedUser.createdAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect(Math.abs(storedProduct.createdAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect(Math.abs(storedProduct.updatedAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect(Math.abs(storedHistory.changedAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect(storedHistory.fromStatus).toBeNull();
  });

  it('order updatedAt changes on update, createdAt does not', async () => {
    // Arrange
    const user = await createUser();
    const created = await testPrisma.order.create({ data: { userId: user.id, ...newOrderKeys() } });
    await sleep(TIMESTAMP_STEP_MS);

    // Act
    await testPrisma.order.update({ where: { id: created.id }, data: { status: OrderStatus.CONFIRMED } });

    // Assert
    const stored = await testPrisma.order.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.status).toBe(OrderStatus.CONFIRMED);
    expect(stored.createdAt).toEqual(created.createdAt);
    expect(stored.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
  });

  it('product updatedAt changes on update, createdAt does not', async () => {
    // Arrange
    const created = await testPrisma.product.create({ data: { name: MOUSE, priceMinor: 199000 } });
    await sleep(TIMESTAMP_STEP_MS);

    // Act
    await testPrisma.product.update({ where: { id: created.id }, data: { priceMinor: 249000 } });

    // Assert
    const stored = await testPrisma.product.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.priceMinor).toBe(249000);
    expect(stored.createdAt).toEqual(created.createdAt);
    expect(stored.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
  });

  it('rejects duplicate user email with users_email_key; one user remains', async () => {
    // Arrange
    const original = await createUser(ANNA.email, ANNA.name);

    // Act
    const error = await captureDbError(
      testPrisma.user.create({ data: { email: ANNA.email, name: 'Another', passwordHash: FIXTURE_PASSWORD_HASH } }),
    );

    // Assert
    expect(error).toEqual(uniqueViolation('users_email_key'));
    expect(await readUsers()).toEqual([original]);
  });

  it('email uniqueness is case-sensitive (plain text unique): Anna@ and anna@ are distinct', async () => {
    // Act
    const lower = await createUser(ANNA.email, ANNA.name);
    const mixed = await createUser('Anna@Example.com', 'Anna 2');

    // Assert
    expect(await readUsers()).toEqual([
      { id: lower.id, email: ANNA.email, name: ANNA.name },
      { id: mixed.id, email: 'Anna@Example.com', name: 'Anna 2' },
    ]);
  });

  it.each([
    { title: 'empty strings', email: '', name: '' },
    { title: 'very long (10 000+ chars)', email: `${'a'.repeat(10_000)}@example.com`, name: '\u00D1'.repeat(10_000) },
    // Non-ASCII on purpose: a Cyrillic internationalised email and name, an emoji and Latin letters with diacritics.
    { title: 'unicode', email: 'анна@пример.рф', name: 'Анна 🚀 Ñandú' },
  ])('accepts user email/name as text without length limit: $title', async ({ email, name }) => {
    // Act
    const user = await createUser(email, name);

    // Assert
    expect(await readUsers()).toEqual([{ id: user.id, email, name }]);
  });

  it.each([
    { title: 'empty string', name: '' },
    { title: 'very long (10 000 chars)', name: '\u00D1'.repeat(10_000) },
    // Non-ASCII on purpose: Cyrillic, an emoji and guillemets are stored unchanged.
    { title: 'unicode', name: 'Клавиатура ⌨️ «Pro»' },
  ])('accepts product name as text without length limit: $title', async ({ name }) => {
    // Act
    const product = await createProduct(name, 100);

    // Assert
    expect(await readProducts()).toEqual([{ id: product.id, name, priceMinor: 100 }]);
  });

  it.each(['DELIVERED', 'created', ''])(
    'rejects status %j outside enum via raw SQL; status stays CREATED',
    async (badStatus) => {
      // Arrange
      const user = await createUser();
      const orderId = await createOrderId(user.id);

      // Act
      const error = await captureDbError(
        testPrisma.$executeRaw`UPDATE orders SET status = ${badStatus}::order_status WHERE id = ${orderId}`,
      );

      // Assert
      expect(error).toEqual({
        prismaCode: 'P2010',
        kind: 'InvalidInputValue',
        pgCode: '22P02',
        constraint: undefined,
        pgMessage: `invalid input value for enum order_status: "${badStatus}"`,
      });
      expect(await readOrders()).toEqual([{ id: orderId, userId: user.id, status: OrderStatus.CREATED }]);
    },
  );

  it('accepts an enum value via the same raw SQL path', async () => {
    // Arrange
    const user = await createUser();
    const orderId = await createOrderId(user.id);

    // Act
    const updated =
      await testPrisma.$executeRaw`UPDATE orders SET status = ${'SHIPPED'}::order_status WHERE id = ${orderId}`;

    // Assert
    expect(updated).toBe(1);
    expect(await readOrders()).toEqual([{ id: orderId, userId: user.id, status: OrderStatus.SHIPPED }]);
  });
});

// ---------------------------------------------------------------------------

describe('physical schema', () => {
  const tstz = { dataType: 'timestamp with time zone', udtName: 'timestamptz', precision: 6 } as const;
  const int4 = { dataType: 'integer', udtName: 'int4', precision: null } as const;
  const text = { dataType: 'text', udtName: 'text', precision: null } as const;
  const status = { dataType: 'USER-DEFINED', udtName: 'order_status', precision: null } as const;

  it('has exactly the seven tables plus the migrations table', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<{ name: string }[]>`
      SELECT table_name::text AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name::text COLLATE "C"`;

    // Assert
    expect(rows.map((row) => row.name)).toEqual([
      '_prisma_migrations',
      'order_items',
      'order_status_history',
      'orders',
      'outbox_events',
      'products',
      'refresh_tokens',
      'users',
    ]);
  });

  it('stage-1 table columns (incl. migration №2 columns) have expected types, nullability and defaults', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<ColumnRow[]>`
      SELECT table_name::text AS "table", column_name::text AS "column", data_type::text AS "dataType",
             udt_name::text AS "udtName", is_nullable::text AS nullable, column_default::text AS "columnDefault",
             datetime_precision::int AS precision
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name::text IN ('users', 'products', 'orders', 'order_items', 'order_status_history')
      ORDER BY table_name::text COLLATE "C", column_name::text COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      { table: 'order_items', column: 'order_id', ...int4, nullable: 'NO', columnDefault: null },
      { table: 'order_items', column: 'product_id', ...int4, nullable: 'NO', columnDefault: null },
      { table: 'order_items', column: 'quantity', ...int4, nullable: 'NO', columnDefault: null },
      { table: 'order_items', column: 'unit_price_minor', ...int4, nullable: 'NO', columnDefault: null },
      {
        table: 'order_status_history',
        column: 'changed_at',
        ...tstz,
        nullable: 'NO',
        columnDefault: 'clock_timestamp()',
      },
      { table: 'order_status_history', column: 'from_status', ...status, nullable: 'YES', columnDefault: null },
      {
        table: 'order_status_history',
        column: 'id',
        ...int4,
        nullable: 'NO',
        columnDefault: "nextval('order_status_history_id_seq'::regclass)",
      },
      { table: 'order_status_history', column: 'order_id', ...int4, nullable: 'NO', columnDefault: null },
      { table: 'order_status_history', column: 'to_status', ...status, nullable: 'NO', columnDefault: null },
      { table: 'orders', column: 'created_at', ...tstz, nullable: 'NO', columnDefault: 'clock_timestamp()' },
      { table: 'orders', column: 'id', ...int4, nullable: 'NO', columnDefault: "nextval('orders_id_seq'::regclass)" },
      { table: 'orders', column: 'idempotency_key', ...text, nullable: 'NO', columnDefault: null },
      { table: 'orders', column: 'request_hash', ...text, nullable: 'NO', columnDefault: null },
      { table: 'orders', column: 'status', ...status, nullable: 'NO', columnDefault: "'CREATED'::order_status" },
      { table: 'orders', column: 'updated_at', ...tstz, nullable: 'NO', columnDefault: null },
      { table: 'orders', column: 'user_id', ...int4, nullable: 'NO', columnDefault: null },
      { table: 'products', column: 'created_at', ...tstz, nullable: 'NO', columnDefault: 'CURRENT_TIMESTAMP' },
      {
        table: 'products',
        column: 'id',
        ...int4,
        nullable: 'NO',
        columnDefault: "nextval('products_id_seq'::regclass)",
      },
      // Optional Idempotency-Key of POST /products (private-api): both null for a product created without one.
      { table: 'products', column: 'idempotency_key', ...text, nullable: 'YES', columnDefault: null },
      { table: 'products', column: 'name', ...text, nullable: 'NO', columnDefault: null },
      { table: 'products', column: 'price_minor', ...int4, nullable: 'NO', columnDefault: null },
      { table: 'products', column: 'request_hash', ...text, nullable: 'YES', columnDefault: null },
      { table: 'products', column: 'updated_at', ...tstz, nullable: 'NO', columnDefault: null },
      { table: 'users', column: 'created_at', ...tstz, nullable: 'NO', columnDefault: 'CURRENT_TIMESTAMP' },
      { table: 'users', column: 'email', ...text, nullable: 'NO', columnDefault: null },
      { table: 'users', column: 'id', ...int4, nullable: 'NO', columnDefault: "nextval('users_id_seq'::regclass)" },
      { table: 'users', column: 'name', ...text, nullable: 'NO', columnDefault: null },
      { table: 'users', column: 'password_hash', ...text, nullable: 'NO', columnDefault: null },
    ]);
  });

  it('stage-1 primary keys: order_items (order_id, product_id), others (id)', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<ConstraintColumnsRow[]>`
      SELECT c.conrelid::regclass::text AS "table", c.conname::text AS name,
             (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns
      FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype = 'p' AND c.conrelid::regclass::text IN ('users', 'products', 'orders', 'order_items', 'order_status_history')
      ORDER BY c.conrelid::regclass::text COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      { table: 'order_items', name: 'order_items_pkey', columns: 'order_id,product_id' },
      { table: 'order_status_history', name: 'order_status_history_pkey', columns: 'id' },
      { table: 'orders', name: 'orders_pkey', columns: 'id' },
      { table: 'products', name: 'products_pkey', columns: 'id' },
      { table: 'users', name: 'users_pkey', columns: 'id' },
    ]);
  });

  it('stage-1 FK delete rules: RESTRICT for user/product, CASCADE for order', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<ForeignKeyRow[]>`
      SELECT c.conname::text AS name, c.conrelid::regclass::text AS "table",
             (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns,
             c.confrelid::regclass::text || '(' ||
             (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
              FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) || ')' AS "references",
             c.confdeltype::text AS "onDelete"
      FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype = 'f' AND c.conrelid::regclass::text IN ('users', 'products', 'orders', 'order_items', 'order_status_history')
      ORDER BY c.conname COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      {
        name: 'order_items_order_id_fkey',
        table: 'order_items',
        columns: 'order_id',
        references: 'orders(id)',
        onDelete: 'c',
      },
      {
        name: 'order_items_product_id_fkey',
        table: 'order_items',
        columns: 'product_id',
        references: 'products(id)',
        onDelete: 'r',
      },
      {
        name: 'order_status_history_order_id_fkey',
        table: 'order_status_history',
        columns: 'order_id',
        references: 'orders(id)',
        onDelete: 'c',
      },
      { name: 'orders_user_id_fkey', table: 'orders', columns: 'user_id', references: 'users(id)', onDelete: 'r' },
    ]);
  });

  it('stage-1 table indexes (incl. the idempotency UNIQUE and the migration №3 keyset indexes) exist with the exact definitions', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<IndexNameDefinitionRow[]>`
      SELECT indexname::text AS name, indexdef AS definition
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename::text IN ('users', 'products', 'orders', 'order_items', 'order_status_history')
      ORDER BY indexname::text COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      {
        name: 'order_items_pkey',
        definition: 'CREATE UNIQUE INDEX order_items_pkey ON public.order_items USING btree (order_id, product_id)',
      },
      {
        name: 'order_items_product_id_idx',
        definition: 'CREATE INDEX order_items_product_id_idx ON public.order_items USING btree (product_id)',
      },
      {
        name: 'order_status_history_order_id_changed_at_idx',
        definition:
          'CREATE INDEX order_status_history_order_id_changed_at_idx ON public.order_status_history USING btree (order_id, changed_at)',
      },
      {
        name: 'order_status_history_pkey',
        definition: 'CREATE UNIQUE INDEX order_status_history_pkey ON public.order_status_history USING btree (id)',
      },
      { name: 'orders_pkey', definition: 'CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)' },
      {
        name: 'orders_status_created_at_id_idx',
        definition:
          'CREATE INDEX orders_status_created_at_id_idx ON public.orders USING btree (status, created_at DESC, id DESC)',
      },
      // migration №3 replaces (user_id, created_at DESC) with this keyset index; the old one is dropped as a redundant prefix.
      {
        name: 'orders_user_id_created_at_id_idx',
        definition:
          'CREATE INDEX orders_user_id_created_at_id_idx ON public.orders USING btree (user_id, created_at DESC, id DESC)',
      },
      {
        name: 'orders_user_id_idempotency_key_key',
        definition:
          'CREATE UNIQUE INDEX orders_user_id_idempotency_key_key ON public.orders USING btree (user_id, idempotency_key)',
      },
      {
        name: 'products_idempotency_key_key',
        definition: 'CREATE UNIQUE INDEX products_idempotency_key_key ON public.products USING btree (idempotency_key)',
      },
      { name: 'products_pkey', definition: 'CREATE UNIQUE INDEX products_pkey ON public.products USING btree (id)' },
      {
        name: 'users_email_key',
        definition: 'CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email)',
      },
      { name: 'users_pkey', definition: 'CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)' },
    ]);
  });

  it('enum order_status has exactly CREATED, CONFIRMED, SHIPPED in this order', async () => {
    // Act
    const labels = await readOrderStatusEnumLabels();

    // Assert
    expect(labels).toEqual(['CREATED', 'CONFIRMED', 'SHIPPED']);
  });
});

// ---------------------------------------------------------------------------

describe('seams: Prisma schema <-> migrations <-> database <-> package API', () => {
  it('generated OrderStatus values match the PostgreSQL enum values', async () => {
    // Act
    const labels = await readOrderStatusEnumLabels();

    // Assert
    expect(Object.values(OrderStatus)).toEqual(labels);
    expect(OrderStatus).toEqual({ CREATED: 'CREATED', CONFIRMED: 'CONFIRMED', SHIPPED: 'SHIPPED' });
  });

  it('prisma migrate status reports the test database up to date', () => {
    // Act
    const result = runPrismaCli(['migrate', 'status']);

    // Assert
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('Database schema is up to date!');
  });

  it('prisma migrate diff finds no drift between schema.prisma and the test database', () => {
    // Act
    const result = runPrismaCli([
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--exit-code',
    ]);

    // Assert: --exit-code => 0 empty diff, 2 drift, 1 error
    expect(
      result.status,
      `orders_test schema differs from prisma/schema.prisma (or diff failed). ` +
        `Recreate the test database with: pnpm --filter @orders/core db:reset:test\n${result.output}`,
    ).toBe(0);
  });

  it('@orders/core entry exports exactly the old database, logger, cache and business-logic entries combined', async () => {
    // Act
    const entry = await import('../src/index.ts');

    // Assert
    expect(Object.keys(entry).toSorted()).toEqual([
      'ALLOWED_TRANSITIONS',
      'CACHE_PING_TIMEOUT_MS',
      'CATALOG_GENERATION_KEY',
      'CATALOG_TTL_SECONDS',
      'ConcurrentModificationError',
      'DATABASE_PING_TIMEOUT_MS',
      'DATABASE_STATEMENT_TIMEOUT_MS',
      'DATABASE_TRANSACTION_TIMEOUT_MS',
      'DomainError',
      'EmailTakenError',
      'HOURS_PER_DAY',
      'IdempotencyConflictError',
      'InvalidCredentialsError',
      'InvalidCursorError',
      'InvalidRefreshTokenError',
      'InvalidStatusTransitionError',
      'LOG_LEVELS',
      'MS_PER_DAY',
      'MS_PER_HOUR',
      'MS_PER_MINUTE',
      'MS_PER_SECOND',
      'NON_ERROR_NAME',
      'NotFoundError',
      'OrderStatus',
      'Prisma',
      'PrismaClient',
      'REDIS_COMMAND_TIMEOUT_MS',
      'REFRESH_TOKEN_TTL_MS',
      'REQUEST_ID_LOG_KEY',
      'RedisUrl',
      'RefreshTokenReusedError',
      'SLOW_QUERY_MESSAGE',
      'SLOW_REDIS_COMMAND_MESSAGE',
      'UnknownProductsError',
      'appendOutboxEvent',
      'cachedProduct',
      'cachedProductList',
      'changeOrderStatus',
      'computeOrderRequestHash',
      'createLogger',
      'createOrder',
      'createPrismaClient',
      'createProduct',
      'createRedisClient',
      'currentLogContext',
      'decodeCursor',
      'encodeCursor',
      'getOrder',
      'getOrderById',
      'getOrderStatusHistory',
      'getOrderStatusHistoryById',
      'getOrderTotalMinor',
      'getProduct',
      'invalidate',
      'invalidateProduct',
      'invalidateProductList',
      'invalidateProductListOrThrow',
      'invalidateProductOrThrow',
      'isForeignKeyViolation',
      'issueRefreshToken',
      'listOrdersByStatus',
      'listProducts',
      'listUserOrders',
      'observeSlowRedisCommands',
      'pingCache',
      'pingDatabase',
      'productKey',
      'productListKey',
      'readThrough',
      'registerUser',
      'registerUserWithSession',
      'revokeRefreshToken',
      'rotateRefreshToken',
      'runWithLogContext',
      'startTimer',
      'updateProductPrice',
      'userExists',
      'verifyCredentials',
    ]);
  });

  it('package "exports": @orders/core resolves to src/index.ts, deep paths are not exported', () => {
    // Arrange: Node's own resolver via package self-reference (works only when package.json has "exports").
    const script = `
      const resolve = (specifier) => {
        try { return import.meta.resolve(specifier); } catch (error) { return error.code; }
      };
      console.log(JSON.stringify([
        resolve('@orders/core'),
        resolve('@orders/core/generated/prisma/client.ts'),
        resolve('@orders/core/prisma/seed.ts'),
        resolve('@orders/core/package.json'),
      ]));`;

    // Act
    const run = runNode(['--input-type=module', '--eval', script]);

    // Assert
    expect(run.status, run.output).toBe(0);
    const resolved: unknown = JSON.parse(run.output.trim().split('\n')[0] ?? '');
    expect(resolved).toEqual([
      new URL('../src/index.ts', import.meta.url).href,
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
    ]);
  });

  it('tests are connected to the test database, never the dev database', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database()::text AS db`;

    // Assert
    expect(rows).toEqual([{ db: 'orders_test' }]);
  });

  it('createPrismaClient(connectionString) connects to the given database', async () => {
    // Arrange
    const client = createPrismaClient(testDatabaseUrl);

    try {
      // Act
      const rows = await client.$queryRaw<{ db: string }[]>`SELECT current_database()::text AS db`;

      // Assert
      expect(rows).toEqual([{ db: 'orders_test' }]);
    } finally {
      await client.$disconnect();
    }
  });

  it('createPrismaClient() without argument uses DATABASE_URL', async () => {
    // Arrange: testing/db/test-env/ points DATABASE_URL at the test DB
    expect(process.env['DATABASE_URL']).toBe(testDatabaseUrl);
    const client = createPrismaClient();

    try {
      // Act
      const rows = await client.$queryRaw<{ db: string }[]>`SELECT current_database()::text AS db`;

      // Assert
      expect(rows).toEqual([{ db: 'orders_test' }]);
    } finally {
      await client.$disconnect();
    }
  });

  it('createPrismaClient(\'\') throws "DATABASE_URL is not set" for an empty connection string', () => {
    // Act
    const act = (): unknown => createPrismaClient('');

    // Assert
    expect(act).toThrow(new Error('DATABASE_URL is not set'));
  });

  it('createPrismaClient() throws "DATABASE_URL is not set" when DATABASE_URL is missing', () => {
    // Arrange
    delete process.env['DATABASE_URL'];

    try {
      // Act + Assert
      expect(() => createPrismaClient()).toThrow(new Error('DATABASE_URL is not set'));
    } finally {
      process.env['DATABASE_URL'] = testDatabaseUrl;
    }
  });
});
