import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { INT4_MAX, INT4_MIN, MAX_ORDER_QUANTITY } from '@orders/contracts';
import { createPrismaClient, getOrderTotalMinor, OrderStatus } from '../src/index.ts';
import { seed } from './seed.ts';
import type { SeedResult } from './types.ts';
import type {
  HistoryRowWithoutId,
  ItemRow,
  OrderRow,
  SeededProductRow,
  UserIdentityRow,
} from '../src/testing/types.ts';
import type { UserCredentials } from '../src/modules/auth/types.ts';
import { testDatabaseUrl, testPrisma, truncateAll } from '../src/testing/db/index.ts';
import { captureDbError, runTsx } from '../src/testing/db/schema-helpers/index.ts';
import { newOrderKeys } from '../src/testing/order-helpers/index.ts';
import { rejectionOf } from '../src/testing/rejection-of/index.ts';
import { FIXTURE_PASSWORD_HASH, insertUser } from '../src/testing/users/index.ts';
import { fixedUuid } from '../src/testing/fixed-uuid/index.ts';
import { PRODUCTS, USERS } from './seed-data.ts';

// ---------------------------------------------------------------------------
// Expected seed data. One rule: values the test only compares (names, emails, passwords) come from seed-data.ts,
// their one source; values the expected arithmetic is built on (prices, quantities, dates, item snapshots, totals,
// request hashes) are written out from the spec as the oracle, so a changed seed price fails here.
// Ids are deterministic because seed truncates with RESTART IDENTITY.
// ---------------------------------------------------------------------------

const ANNA = 1;
const BORIS = 2;
const KEYBOARD = 1;
const MOUSE = 2;
const MONITOR = 3;

const EXPECTED_RESULT = {
  users: { anna: ANNA, boris: BORIS },
  products: { keyboard: KEYBOARD, mouse: MOUSE, monitor: MONITOR },
  orders: [1, 2, 3],
} as const satisfies SeedResult;

const EXPECTED_USERS = [
  { id: ANNA, email: USERS.anna.email, name: USERS.anna.name },
  { id: BORIS, email: USERS.boris.email, name: USERS.boris.name },
] as const;

const EXPECTED_PRODUCTS = [
  { id: KEYBOARD, name: PRODUCTS.keyboard.name, priceMinor: 499000 },
  { id: MOUSE, name: PRODUCTS.mouse.name, priceMinor: 249000 },
  { id: MONITOR, name: PRODUCTS.monitor.name, priceMinor: 2499000 },
] as const;

/**
 * requestHash = SHA-256 (lowercase hex) of the canonical JSON of the order's items: an array of
 * {"productId","quantity"} (keys in this order, no whitespace) sorted by productId ascending:
 *   order 1: [{"productId":1,"quantity":1},{"productId":2,"quantity":2}]
 *   order 2: [{"productId":3,"quantity":1}]
 *   order 3: [{"productId":2,"quantity":1},{"productId":3,"quantity":2}]
 */
const EXPECTED_ORDERS = [
  {
    id: 1,
    userId: ANNA,
    status: OrderStatus.SHIPPED,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    idempotencyKey: 'seed-order-1',
    requestHash: '72c55504314a2749d182df3b68e21ab2b9bdb9a144e3a68deb780c259e59f1d5',
  },
  {
    id: 2,
    userId: ANNA,
    status: OrderStatus.CREATED,
    createdAt: new Date('2026-12-05T15:00:00.000Z'),
    idempotencyKey: 'seed-order-2',
    requestHash: '225c7ce742c6607ad567bb2bac994b718e3b691cb9d19f160ba7f74733d92167',
  },
  {
    id: 3,
    userId: BORIS,
    status: OrderStatus.CONFIRMED,
    createdAt: new Date('2026-12-03T11:00:00.000Z'),
    idempotencyKey: 'seed-order-3',
    requestHash: 'cf7107f0849b49931ddf3f0084cdf70473eea9c88cdc9c49679bf5b435c76446',
  },
] as const;

/** Dev-only passwords; seed stores only their argon2id hashes. */
const DEV_PASSWORDS = [
  { userId: ANNA, password: USERS.anna.password, otherPassword: USERS.boris.password },
  { userId: BORIS, password: USERS.boris.password, otherPassword: USERS.anna.password },
] as const;

/** PHC string of argon2id: $argon2id$v=19$m=<mem>,t=<time>,p=<par>$<salt>$<hash> (base64 without padding). */
const ARGON2ID_PHC = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

/** Fixture rows need a password hash; the database stores any text, hashing is business-logic's job. */

const EXPECTED_ITEMS = [
  { orderId: 1, productId: KEYBOARD, quantity: 1, unitPriceMinor: 499000 },
  { orderId: 1, productId: MOUSE, quantity: 2, unitPriceMinor: 199000 },
  { orderId: 2, productId: MONITOR, quantity: 1, unitPriceMinor: 2499000 },
  { orderId: 3, productId: MOUSE, quantity: 1, unitPriceMinor: 199000 },
  { orderId: 3, productId: MONITOR, quantity: 2, unitPriceMinor: 2499000 },
] as const;

const EXPECTED_HISTORY = [
  { orderId: 1, fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: new Date('2026-12-01T10:00:00.000Z') },
  {
    orderId: 1,
    fromStatus: OrderStatus.CREATED,
    toStatus: OrderStatus.CONFIRMED,
    changedAt: new Date('2026-12-01T12:00:00.000Z'),
  },
  {
    orderId: 1,
    fromStatus: OrderStatus.CONFIRMED,
    toStatus: OrderStatus.SHIPPED,
    changedAt: new Date('2026-12-02T09:00:00.000Z'),
  },
  { orderId: 2, fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: new Date('2026-12-05T15:00:00.000Z') },
  { orderId: 3, fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: new Date('2026-12-03T11:00:00.000Z') },
  {
    orderId: 3,
    fromStatus: OrderStatus.CREATED,
    toStatus: OrderStatus.CONFIRMED,
    changedAt: new Date('2026-12-03T14:00:00.000Z'),
  },
] as const;

/** o1 = 499000×1 + 199000×2; o2 = 2499000×1; o3 = 199000×1 + 2499000×2. */
const EXPECTED_TOTALS = [
  { orderId: 1, total: 897000n },
  { orderId: 2, total: 2499000n },
  { orderId: 3, total: 5197000n },
] as const;

// ---------------------------------------------------------------------------
// Readers (real rows from the test DB)
// ---------------------------------------------------------------------------

async function readUsers(): Promise<UserIdentityRow[]> {
  return testPrisma.user.findMany({ select: { id: true, email: true, name: true }, orderBy: { id: 'asc' } });
}

async function readProducts(): Promise<SeededProductRow[]> {
  return testPrisma.product.findMany({ select: { id: true, name: true, priceMinor: true }, orderBy: { id: 'asc' } });
}

async function readOrders(): Promise<OrderRow[]> {
  return testPrisma.order.findMany({
    select: { id: true, userId: true, status: true, createdAt: true, idempotencyKey: true, requestHash: true },
    orderBy: { id: 'asc' },
  });
}

async function readPasswordHashes(): Promise<UserCredentials[]> {
  return testPrisma.user.findMany({ select: { id: true, passwordHash: true }, orderBy: { id: 'asc' } });
}

/** @node-rs/argon2 is loaded lazily so a missing dependency fails only the tests that verify hashes. */
async function verifyArgon2(hash: string, password: string): Promise<boolean> {
  const argon2 = await import('@node-rs/argon2');
  return argon2.verify(hash, password);
}

async function readItems(): Promise<ItemRow[]> {
  return testPrisma.orderItem.findMany({
    select: { orderId: true, productId: true, quantity: true, unitPriceMinor: true },
    orderBy: [{ orderId: 'asc' }, { productId: 'asc' }],
  });
}

async function readHistory(): Promise<HistoryRowWithoutId[]> {
  return testPrisma.orderStatusHistory.findMany({
    select: { orderId: true, fromStatus: true, toStatus: true, changedAt: true },
    orderBy: [{ orderId: 'asc' }, { changedAt: 'asc' }, { id: 'asc' }],
  });
}

async function readHistoryIds(): Promise<number[]> {
  const rows = await testPrisma.orderStatusHistory.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  return rows.map((row) => row.id);
}

/**
 * Every column of all 7 tables except the ones that default to now() and are not fixed by the spec
 * (users.created_at, products.created_at/updated_at, orders.updated_at, refresh_tokens.created_at) — those
 * differ between runs by design — and users.password_hash (argon2id with a random salt, verified separately).
 */
async function readFullSnapshot(): Promise<unknown> {
  return {
    users: await readUsers(),
    products: await readProducts(),
    orders: await readOrders(),
    items: await readItems(),
    history: await testPrisma.orderStatusHistory.findMany({
      select: { id: true, orderId: true, fromStatus: true, toStatus: true, changedAt: true },
      orderBy: { id: 'asc' },
    }),
    refreshTokens: await testPrisma.refreshToken.findMany({
      select: {
        id: true,
        userId: true,
        familyId: true,
        tokenHash: true,
        expiresAt: true,
        revokedAt: true,
        replacedById: true,
      },
      orderBy: { tokenHash: 'asc' },
    }),
    outboxEvents: await testPrisma.outboxEvent.findMany({
      select: {
        id: true,
        type: true,
        version: true,
        payload: true,
        occurredAt: true,
        processedAt: true,
        attempts: true,
        lastError: true,
      },
      orderBy: { id: 'asc' },
    }),
  };
}

const EMPTY_TABLES = {
  users: [],
  products: [],
  orders: [],
  items: [],
  history: [],
  refreshTokens: [],
  outboxEvents: [],
} as const;

interface HistoryEntry {
  readonly id: number;
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}

/** Spec §4 order of history: by changed_at, ties (equal changed_at) resolved by id — larger id is later. */
function byChangedAtThenId(a: HistoryEntry, b: HistoryEntry): number {
  return a.changedAt.getTime() - b.changedAt.getTime() || a.id - b.id;
}

function changedAtNeverDecreases(entries: readonly HistoryEntry[]): boolean {
  return entries
    .slice(1)
    .every((entry, index) => entry.changedAt.getTime() >= (entries[index]?.changedAt.getTime() ?? 0));
}

/**
 * Per-order facts of the spec §4 invariant, derived from all orders and all history rows.
 * Rows are sorted in JS (not by the DB) so a tie on changed_at is resolved by id regardless of physical row order.
 */
async function readStatusInvariantFacts(): Promise<InvariantFacts[]> {
  const orders = await testPrisma.order.findMany({
    select: {
      id: true,
      status: true,
      createdAt: true,
      statusHistory: { select: { id: true, fromStatus: true, toStatus: true, changedAt: true } },
    },
    orderBy: { id: 'asc' },
  });
  return orders.map((order): InvariantFacts => {
    const history = order.statusHistory.toSorted(byChangedAtThenId);
    const inIdOrder = order.statusHistory.toSorted((a, b) => a.id - b.id);
    const rest = history.slice(1);
    return {
      orderId: order.id,
      hasHistory: history.length > 0,
      statusEqualsLastToStatus: history.at(-1)?.toStatus === order.status,
      firstFromStatus: history[0]?.fromStatus,
      chainIsContinuous: rest.every((entry, index) => entry.fromStatus === history[index]?.toStatus),
      changedAtNonDecreasingInIdOrder: changedAtNeverDecreases(inIdOrder),
      createdAtEqualsFirstChangedAt: history[0]?.changedAt.getTime() === order.createdAt.getTime(),
    };
  });
}

interface InvariantFacts {
  readonly orderId: number;
  readonly hasHistory: boolean;
  readonly statusEqualsLastToStatus: boolean;
  readonly firstFromStatus: OrderStatus | null | undefined;
  readonly chainIsContinuous: boolean;
  readonly changedAtNonDecreasingInIdOrder: boolean;
  readonly createdAtEqualsFirstChangedAt: boolean;
}

function invariantHolds(orderId: number): InvariantFacts {
  return {
    orderId,
    hasHistory: true,
    statusEqualsLastToStatus: true,
    firstFromStatus: null,
    chainIsContinuous: true,
    changedAtNonDecreasingInIdOrder: true,
    createdAtEqualsFirstChangedAt: true,
  };
}

/** Per order: whether history times strictly increase (spec §6 seed data has no ties). */
async function readChangedAtStrictlyIncreasingByOrder(): Promise<{ orderId: number; strictlyIncreasing: boolean }[]> {
  const orders = await testPrisma.order.findMany({
    select: {
      id: true,
      statusHistory: { select: { changedAt: true }, orderBy: [{ changedAt: 'asc' }, { id: 'asc' }] },
    },
    orderBy: { id: 'asc' },
  });
  return orders.map((order) => ({
    orderId: order.id,
    strictlyIncreasing: order.statusHistory
      .slice(1)
      .every((entry, index) => entry.changedAt.getTime() > (order.statusHistory[index]?.changedAt.getTime() ?? 0)),
  }));
}

const TIE_T0 = new Date('2026-12-07T10:00:00.000Z');
const TIE_T1 = new Date('2026-12-07T12:00:00.000Z');

/**
 * One order whose last two history rows share changed_at = TIE_T1:
 * CREATED (t0, id 1), CREATED→CONFIRMED (t1, id 100), CONFIRMED→SHIPPED (t1, id 101).
 * id 101 is inserted before id 100, so physical row order disagrees with id order.
 */
async function insertOrderWithTiedHistory(status: OrderStatus): Promise<number> {
  const userId = await insertUser('tie@example.com', 'Tie');
  const order = await testPrisma.order.create({ data: { userId, status, createdAt: TIE_T0, ...newOrderKeys() } });
  await testPrisma.orderStatusHistory.create({
    data: { orderId: order.id, fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: TIE_T0 },
  });
  await testPrisma.orderStatusHistory.create({
    data: {
      id: 101,
      orderId: order.id,
      fromStatus: OrderStatus.CONFIRMED,
      toStatus: OrderStatus.SHIPPED,
      changedAt: TIE_T1,
    },
  });
  await testPrisma.orderStatusHistory.create({
    data: {
      id: 100,
      orderId: order.id,
      fromStatus: OrderStatus.CREATED,
      toStatus: OrderStatus.CONFIRMED,
      changedAt: TIE_T1,
    },
  });
  return order.id;
}

/** Rows that are not part of the seed; used to prove seed replaces (or, on failure, preserves) them. */
async function insertForeignData(): Promise<void> {
  const outsiderId = await insertUser('outsider@example.com', 'Outsider');
  await insertUser('second@example.com', 'Second');
  await insertUser('third@example.com', 'Third');
  const product = await testPrisma.product.create({ data: { name: 'Kettle', priceMinor: 100 } });
  await testPrisma.product.create({ data: { name: 'Lamp', priceMinor: 200 } });
  await testPrisma.product.create({ data: { name: 'Cable', priceMinor: 300 } });
  await testPrisma.product.create({ data: { name: 'Table', priceMinor: 400 } });
  await testPrisma.order.create({
    data: {
      userId: outsiderId,
      // The same key as a seed order: seed must replace it, not collide with it.
      idempotencyKey: 'seed-order-1',
      requestHash: 'foreign-request-hash',
      status: OrderStatus.CONFIRMED,
      createdAt: new Date('2020-01-01T00:00:00.000Z'),
      items: { create: [{ productId: product.id, quantity: 7, unitPriceMinor: 100 }] },
      statusHistory: {
        create: [
          { fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: new Date('2020-01-01T00:00:00.000Z') },
          {
            fromStatus: OrderStatus.CREATED,
            toStatus: OrderStatus.CONFIRMED,
            changedAt: new Date('2020-01-02T00:00:00.000Z'),
          },
        ],
      },
    },
  });
  await testPrisma.refreshToken.create({
    data: {
      id: FOREIGN_TOKEN_ID,
      userId: outsiderId,
      familyId: FOREIGN_FAMILY_ID,
      tokenHash: 'foreign-token-hash',
      expiresAt: new Date('2020-01-31T00:00:00.000Z'),
    },
  });
  await testPrisma.outboxEvent.create({
    data: {
      id: FOREIGN_EVENT_ID,
      type: 'order.created',
      payload: { orderId: 1, userId: outsiderId, totalMinor: 700, items: [] },
      occurredAt: new Date('2020-01-01T00:00:00.000Z'),
    },
  });
}

const FOREIGN_TOKEN_ID = fixedUuid(1);
const FOREIGN_FAMILY_ID = fixedUuid(2);
const FOREIGN_EVENT_ID = fixedUuid(3);

// ---------------------------------------------------------------------------

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('seed: data', () => {
  it('returns the ids of the seeded rows', async () => {
    // Act
    const result = await seed(testPrisma);

    // Assert
    expect(result).toEqual(EXPECTED_RESULT);
  });

  it('seeds exactly the specified users', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readUsers()).toEqual(EXPECTED_USERS);
  });

  it('seeds exactly the specified products with current prices', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readProducts()).toEqual(EXPECTED_PRODUCTS);
  });

  it('seeds exactly the specified order items', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readItems()).toEqual(EXPECTED_ITEMS);
  });

  it('seeds exactly the specified status history', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readHistory()).toEqual(EXPECTED_HISTORY);
  });

  it('orders: owner, status, createdAt', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readOrders()).toEqual(EXPECTED_ORDERS);
  });

  it('works through a separately created client, not only the shared test client', async () => {
    // Arrange
    const otherClient = createPrismaClient(testDatabaseUrl);

    try {
      // Act
      const result = await seed(otherClient);

      // Assert
      expect(result).toEqual(EXPECTED_RESULT);
      expect(await readOrders()).toEqual(EXPECTED_ORDERS);
    } finally {
      await otherClient.$disconnect();
    }
  });
});

describe('seed: status invariant (spec §4) over all orders', () => {
  it('invariant: orders.status equals last history entry, chain starts at null, is continuous, time never goes back', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readStatusInvariantFacts()).toEqual([invariantHolds(1), invariantHolds(2), invariantHolds(3)]);
  });

  it('seed history times strictly increase within every order (spec §6: no ties in seed data)', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(await readChangedAtStrictlyIncreasingByOrder()).toEqual([
      { orderId: 1, strictlyIncreasing: true },
      { orderId: 2, strictlyIncreasing: true },
      { orderId: 3, strictlyIncreasing: true },
    ]);
  });

  it('the strict-increase check detects a tie (guards against a vacuous check)', async () => {
    // Arrange
    const orderId = await insertOrderWithTiedHistory(OrderStatus.SHIPPED);

    // Act
    const facts = await readChangedAtStrictlyIncreasingByOrder();

    // Assert
    expect(facts).toEqual([{ orderId, strictlyIncreasing: false }]);
  });

  it('the invariant check detects a broken order (guards against a vacuous check)', async () => {
    // Arrange
    await seed(testPrisma);

    // Act
    await testPrisma.order.update({ where: { id: 2 }, data: { status: OrderStatus.SHIPPED } });

    // Assert
    expect(await readStatusInvariantFacts()).toEqual([
      invariantHolds(1),
      { ...invariantHolds(2), statusEqualsLastToStatus: false },
      invariantHolds(3),
    ]);
  });
});

describe('status invariant: equal changed_at is resolved by id (larger id is last)', () => {
  it('holds when status is SHIPPED and CONFIRMED→SHIPPED (id 101) ties with CREATED→CONFIRMED (id 100)', async () => {
    // Arrange
    const orderId = await insertOrderWithTiedHistory(OrderStatus.SHIPPED);

    // Act
    const facts = await readStatusInvariantFacts();

    // Assert
    expect(facts).toEqual([invariantHolds(orderId)]);
  });

  it('is violated when status is CONFIRMED with the same tie (CONFIRMED is not the last entry)', async () => {
    // Arrange
    const orderId = await insertOrderWithTiedHistory(OrderStatus.CONFIRMED);

    // Act
    const facts = await readStatusInvariantFacts();

    // Assert
    expect(facts).toEqual([{ ...invariantHolds(orderId), statusEqualsLastToStatus: false }]);
  });

  it('the tie fixture really has equal changed_at and ids 100 < 101 (sanity of the fixture)', async () => {
    // Act
    const orderId = await insertOrderWithTiedHistory(OrderStatus.SHIPPED);

    // Assert
    expect(
      await testPrisma.orderStatusHistory.findMany({
        select: { id: true, orderId: true, fromStatus: true, toStatus: true, changedAt: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual([
      { id: 1, orderId, fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: TIE_T0 },
      { id: 100, orderId, fromStatus: OrderStatus.CREATED, toStatus: OrderStatus.CONFIRMED, changedAt: TIE_T1 },
      { id: 101, orderId, fromStatus: OrderStatus.CONFIRMED, toStatus: OrderStatus.SHIPPED, changedAt: TIE_T1 },
    ]);
  });

  it('detects a history row whose changed_at goes back relative to a smaller id', async () => {
    // Arrange: id 3 (CONFIRMED→SHIPPED) is earlier in time than id 2 (CREATED→CONFIRMED).
    const userId = await insertUser('back@example.com', 'Back');
    const order = await testPrisma.order.create({
      data: {
        userId,
        ...newOrderKeys(),
        status: OrderStatus.SHIPPED,
        createdAt: TIE_T0,
        statusHistory: {
          create: [
            { fromStatus: null, toStatus: OrderStatus.CREATED, changedAt: TIE_T0 },
            {
              fromStatus: OrderStatus.CREATED,
              toStatus: OrderStatus.CONFIRMED,
              changedAt: new Date('2026-12-07T14:00:00.000Z'),
            },
            { fromStatus: OrderStatus.CONFIRMED, toStatus: OrderStatus.SHIPPED, changedAt: TIE_T1 },
          ],
        },
      },
    });

    // Act
    const facts = await readStatusInvariantFacts();

    // Assert: by (changed_at, id) the chain is CREATED, →SHIPPED, →CONFIRMED.
    expect(facts).toEqual([
      {
        ...invariantHolds(order.id),
        statusEqualsLastToStatus: false,
        chainIsContinuous: false,
        changedAtNonDecreasingInIdOrder: false,
      },
    ]);
  });
});

describe('seed: price snapshot', () => {
  it('price snapshot: price change does not affect old orders', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    const mouse = await testPrisma.product.findUniqueOrThrow({ where: { id: MOUSE }, select: { priceMinor: true } });
    expect(mouse).toEqual({ priceMinor: 249000 });
    const mouseItems = await testPrisma.orderItem.findMany({
      where: { productId: MOUSE },
      select: { orderId: true, unitPriceMinor: true },
      orderBy: { orderId: 'asc' },
    });
    expect(mouseItems).toEqual([
      { orderId: 1, unitPriceMinor: 199000 },
      { orderId: 3, unitPriceMinor: 199000 },
    ]);
    expect(
      await Promise.all(EXPECTED_TOTALS.map(async ({ orderId }) => getOrderTotalMinor(testPrisma, orderId))),
    ).toEqual([897000n, 2499000n, 5197000n]);
  });

  it('price snapshot: changing price again still keeps totals', async () => {
    // Arrange
    await seed(testPrisma);

    // Act
    await testPrisma.product.update({ where: { id: MONITOR }, data: { priceMinor: 3000000 } });

    // Assert
    expect(
      await Promise.all(EXPECTED_TOTALS.map(async ({ orderId }) => getOrderTotalMinor(testPrisma, orderId))),
    ).toEqual([897000n, 2499000n, 5197000n]);
    expect(await readItems()).toEqual(EXPECTED_ITEMS);
    expect(await readProducts()).toEqual([
      { id: KEYBOARD, name: PRODUCTS.keyboard.name, priceMinor: 499000 },
      { id: MOUSE, name: PRODUCTS.mouse.name, priceMinor: 249000 },
      { id: MONITOR, name: PRODUCTS.monitor.name, priceMinor: 3000000 },
    ]);
  });

  it('item unit prices are taken from the stored product price, not hardcoded', async () => {
    // Arrange: a real trigger makes every stored product price differ from the literal in seed code by +1.
    await testPrisma.$executeRawUnsafe(
      `CREATE FUNCTION seed_test_price_probe() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN NEW.price_minor := NEW.price_minor + 1; RETURN NEW; END $$`,
    );
    await testPrisma.$executeRawUnsafe(
      'CREATE TRIGGER seed_test_price_probe BEFORE INSERT ON products FOR EACH ROW EXECUTE FUNCTION seed_test_price_probe()',
    );

    try {
      // Act
      await seed(testPrisma);

      // Assert: items carry the price as stored at item creation; the later mouse update sets 249000 exactly.
      expect(await readItems()).toEqual([
        { orderId: 1, productId: KEYBOARD, quantity: 1, unitPriceMinor: 499001 },
        { orderId: 1, productId: MOUSE, quantity: 2, unitPriceMinor: 199001 },
        { orderId: 2, productId: MONITOR, quantity: 1, unitPriceMinor: 2499001 },
        { orderId: 3, productId: MOUSE, quantity: 1, unitPriceMinor: 199001 },
        { orderId: 3, productId: MONITOR, quantity: 2, unitPriceMinor: 2499001 },
      ]);
      expect(await readProducts()).toEqual([
        { id: KEYBOARD, name: PRODUCTS.keyboard.name, priceMinor: 499001 },
        { id: MOUSE, name: PRODUCTS.mouse.name, priceMinor: 249000 },
        { id: MONITOR, name: PRODUCTS.monitor.name, priceMinor: 2499001 },
      ]);
    } finally {
      await testPrisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS seed_test_price_probe ON products');
      await testPrisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS seed_test_price_probe()');
    }
  });
});

describe('seed: idempotency and replacement', () => {
  it('is idempotent', async () => {
    // Arrange
    const firstResult = await seed(testPrisma);
    const firstSnapshot = await readFullSnapshot();

    // Act
    const secondResult = await seed(testPrisma);

    // Assert
    expect(secondResult).toEqual(firstResult);
    expect(await readFullSnapshot()).toEqual(firstSnapshot);
    expect(await readHistoryIds()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('replaces pre-existing data and restarts ids at 1', async () => {
    // Arrange: 3 users, 4 products, 1 order (key seed-order-1) with 1 item and 2 history rows advance every
    // sequence; plus 1 refresh token and 1 outbox event that belong to the replaced data.
    await insertForeignData();

    // Act
    const result = await seed(testPrisma);

    // Assert
    expect(result).toEqual(EXPECTED_RESULT);
    expect(await readUsers()).toEqual(EXPECTED_USERS);
    expect(await readProducts()).toEqual(EXPECTED_PRODUCTS);
    expect(await readOrders()).toEqual(EXPECTED_ORDERS);
    expect(await readItems()).toEqual(EXPECTED_ITEMS);
    expect(await readHistory()).toEqual(EXPECTED_HISTORY);
    expect(await readHistoryIds()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('leaves no refresh tokens or outbox events of the replaced data behind', async () => {
    // Arrange
    await insertForeignData();

    // Act
    await seed(testPrisma);

    // Assert: seed creates neither tokens nor events, and stale ones would point at replaced users/orders.
    expect(await testPrisma.refreshToken.findMany()).toEqual([]);
    expect(await testPrisma.outboxEvent.findMany()).toEqual([]);
  });
});

describe('seed: credentials and idempotency keys (migration №2)', () => {
  it('stores an argon2id PHC hash for every user, never the dev password itself', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    const hashes = await readPasswordHashes();
    expect(hashes.map(({ id }) => id)).toEqual([ANNA, BORIS]);
    expect(hashes.map(({ passwordHash }) => ARGON2ID_PHC.test(passwordHash))).toEqual([true, true]);
    expect(hashes.map(({ passwordHash }) => passwordHash)).not.toContain(USERS.anna.password);
    expect(hashes.map(({ passwordHash }) => passwordHash)).not.toContain(USERS.boris.password);
  });

  it.each(DEV_PASSWORDS)(
    'user $userId: the stored hash verifies with its dev password and not with the other user password',
    async ({ userId, password, otherPassword }) => {
      // Arrange
      await seed(testPrisma);
      const { passwordHash } = await testPrisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { passwordHash: true },
      });

      // Act
      const verified = {
        own: await verifyArgon2(passwordHash, password),
        other: await verifyArgon2(passwordHash, otherPassword),
      };

      // Assert
      expect(verified).toEqual({ own: true, other: false });
    },
  );

  it('a re-run of seed stores hashes that still verify with the dev passwords', async () => {
    // Arrange
    await seed(testPrisma);

    // Act
    await seed(testPrisma);

    // Assert: rows come back as [anna, boris], the same order as DEV_PASSWORDS.
    const hashes = await readPasswordHashes();
    expect(hashes.map(({ id }) => id)).toEqual(DEV_PASSWORDS.map(({ userId }) => userId));
    expect(
      await Promise.all(
        hashes.map(async ({ passwordHash }, index) => verifyArgon2(passwordHash, DEV_PASSWORDS[index]?.password ?? '')),
      ),
    ).toEqual([true, true]);
  });

  it('orders carry the keys seed-order-1..3 and the SHA-256 of their canonical items', async () => {
    // Act
    await seed(testPrisma);

    // Assert
    expect(
      await testPrisma.order.findMany({
        select: { id: true, idempotencyKey: true, requestHash: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(EXPECTED_ORDERS.map(({ id, idempotencyKey, requestHash }) => ({ id, idempotencyKey, requestHash })));
  });

  it('the canonical form in EXPECTED_ORDERS really hashes to the expected values (sanity of the fixture)', () => {
    // Arrange
    const canonical = [
      '[{"productId":1,"quantity":1},{"productId":2,"quantity":2}]',
      '[{"productId":3,"quantity":1}]',
      '[{"productId":2,"quantity":1},{"productId":3,"quantity":2}]',
    ];

    // Act
    const hashes = canonical.map((json) => createHash('sha256').update(json, 'utf8').digest('hex'));

    // Assert
    expect(hashes).toEqual(EXPECTED_ORDERS.map(({ requestHash }) => requestHash));
  });
});

describe('seed: atomicity', () => {
  it('is atomic: failure mid-seed leaves previous data intact', async () => {
    // Arrange
    await insertForeignData();
    const before = await readFullSnapshot();
    await testPrisma.$executeRawUnsafe(
      `CREATE FUNCTION seed_test_fail_probe() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'seed atomicity probe'; END $$`,
    );
    await testPrisma.$executeRawUnsafe(
      'CREATE TRIGGER seed_test_fail_probe BEFORE INSERT ON order_status_history FOR EACH ROW EXECUTE FUNCTION seed_test_fail_probe()',
    );

    try {
      // Act
      const error = await captureDbError(seed(testPrisma));

      // Assert: the trigger's exception (SQLSTATE P0001) is what rejected seed.
      expect(error).toEqual({
        prismaCode: expect.stringMatching(/^P20(10|39)$/),
        kind: 'postgres',
        pgCode: 'P0001',
        constraint: undefined,
        pgMessage: 'seed atomicity probe',
      });
      // TRUNCATE and every insert before the failure were rolled back.
      expect(await readFullSnapshot()).toEqual(before);
    } finally {
      await testPrisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS seed_test_fail_probe ON order_status_history');
      await testPrisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS seed_test_fail_probe()');
    }
  });

  it('the pre-existing data in the atomicity test is really foreign (sanity of the fixture)', async () => {
    // Act
    await insertForeignData();

    // Assert: none of the seed rows are present, so "nothing of seed" in the atomicity test is meaningful.
    expect(await readUsers()).toEqual([
      { id: 1, email: 'outsider@example.com', name: 'Outsider' },
      { id: 2, email: 'second@example.com', name: 'Second' },
      { id: 3, email: 'third@example.com', name: 'Third' },
    ]);
    expect(await readProducts()).toEqual([
      { id: 1, name: 'Kettle', priceMinor: 100 },
      { id: 2, name: 'Lamp', priceMinor: 200 },
      { id: 3, name: 'Cable', priceMinor: 300 },
      { id: 4, name: 'Table', priceMinor: 400 },
    ]);
  });
});

describe('seed: running prisma/seed.ts directly', () => {
  it('seeds the database from DATABASE_URL, prints the result and exits 0', async () => {
    // Act
    const run = runTsx(['prisma/seed.ts']);

    // Assert
    expect(run.status, run.output).toBe(0);
    expect(run.output).toMatch(/anna\W+1\b/);
    expect(run.output).toMatch(/monitor\W+3\b/);
    expect(await readUsers()).toEqual(EXPECTED_USERS);
    expect(await readProducts()).toEqual(EXPECTED_PRODUCTS);
    expect(await readOrders()).toEqual(EXPECTED_ORDERS);
    expect(await readItems()).toEqual(EXPECTED_ITEMS);
    expect(await readHistory()).toEqual(EXPECTED_HISTORY);
  });

  it('importing the package entry does not run the seed', async () => {
    // Act
    const run = runTsx(['--input-type=module', '--eval', "import './src/index.ts';"]);

    // Assert
    expect(run.status, run.output).toBe(0);
    expect(await readFullSnapshot()).toEqual(EMPTY_TABLES);
  });
});

// ---------------------------------------------------------------------------

describe('getOrderTotalMinor', () => {
  async function createOrderWithItems(
    items: readonly { readonly name: string; readonly quantity: number; readonly unitPriceMinor: number }[],
  ): Promise<number> {
    const user = await testPrisma.user.upsert({
      where: { email: 'total@example.com' },
      create: { email: 'total@example.com', name: 'Total', passwordHash: FIXTURE_PASSWORD_HASH },
      update: {},
    });
    const order = await testPrisma.order.create({ data: { userId: user.id, ...newOrderKeys() }, select: { id: true } });
    for (const item of items) {
      const product = await testPrisma.product.create({ data: { name: item.name, priceMinor: item.unitPriceMinor } });
      await testPrisma.orderItem.create({
        data: {
          orderId: order.id,
          productId: product.id,
          quantity: item.quantity,
          unitPriceMinor: item.unitPriceMinor,
        },
      });
    }
    return order.id;
  }

  it.each(EXPECTED_TOTALS)(
    'sums quantity × unit price of seeded order $orderId → $total',
    async ({ orderId, total }) => {
      // Arrange
      await seed(testPrisma);

      // Act
      const result = await getOrderTotalMinor(testPrisma, orderId);

      // Assert
      expect(result).toBe(total);
    },
  );

  it('returns a JS bigint, not number/Decimal/string (raw SQL ↔ TS seam)', async () => {
    // Arrange
    const orderId = await createOrderWithItems([{ name: 'A', quantity: 3, unitPriceMinor: 1000 }]);

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(typeof result).toBe('bigint');
    expect(result).toBe(3000n);
  });

  it('counts only the items of the requested order', async () => {
    // Arrange
    const first = await createOrderWithItems([{ name: 'A', quantity: 2, unitPriceMinor: 500 }]);
    const second = await createOrderWithItems([
      { name: 'B', quantity: 1, unitPriceMinor: 70 },
      { name: 'C', quantity: 4, unitPriceMinor: 3 },
    ]);

    // Act
    const totals = [await getOrderTotalMinor(testPrisma, first), await getOrderTotalMinor(testPrisma, second)];

    // Assert
    expect(totals).toEqual([1000n, 82n]);
  });

  it('returns 0n for an order without items', async () => {
    // Arrange
    const orderId = await createOrderWithItems([]);

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(typeof result).toBe('bigint');
    expect(result).toBe(0n);
  });

  it('returns 0n for items priced 0 (price boundary)', async () => {
    // Arrange
    const orderId = await createOrderWithItems([{ name: 'Free', quantity: 5, unitPriceMinor: 0 }]);

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(result).toBe(0n);
  });

  it.each([{ orderId: 999 }, { orderId: 0 }, { orderId: -1 }, { orderId: INT4_MAX }, { orderId: INT4_MIN }])(
    'returns 0n for a non-existent order id $orderId',
    async ({ orderId }) => {
      // Arrange
      await seed(testPrisma);

      // Act
      const result = await getOrderTotalMinor(testPrisma, orderId);

      // Assert
      expect(typeof result).toBe('bigint');
      expect(result).toBe(0n);
    },
  );

  it.each([
    { title: 'NaN', orderId: Number.NaN, message: 'orderId must be an integer in int4 range, got NaN' },
    { title: 'a fraction', orderId: 1.5, message: 'orderId must be an integer in int4 range, got 1.5' },
    {
      title: 'Infinity',
      orderId: Number.POSITIVE_INFINITY,
      message: 'orderId must be an integer in int4 range, got Infinity',
    },
    {
      title: '-Infinity',
      orderId: Number.NEGATIVE_INFINITY,
      message: 'orderId must be an integer in int4 range, got -Infinity',
    },
    {
      title: 'int4 max + 1',
      orderId: INT4_MAX + 1,
      message: `orderId must be an integer in int4 range, got ${INT4_MAX + 1}`,
    },
    {
      title: 'int4 min - 1',
      orderId: INT4_MIN - 1,
      message: `orderId must be an integer in int4 range, got ${INT4_MIN - 1}`,
    },
  ])('rejects $title with RangeError before querying', async ({ orderId, message }) => {
    // Arrange
    await seed(testPrisma);
    const before = await readFullSnapshot();

    // Act
    const error = await rejectionOf(getOrderTotalMinor(testPrisma, orderId));

    // Assert
    expect(error).toBeInstanceOf(RangeError);
    expect(error).toHaveProperty('message', message);
    expect(await readFullSnapshot()).toEqual(before);
  });

  it('does not overflow int4: monitor ×1000 @2499000 → 2499000000n', async () => {
    // Arrange
    const orderId = await createOrderWithItems([{ name: 'Monitor', quantity: 1000, unitPriceMinor: 2499000 }]);

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(result).toBe(2499000000n);
  });

  it('does not overflow int4 when each item fits but the sum does not', async () => {
    // Arrange
    const orderId = await createOrderWithItems([
      { name: 'A', quantity: 1, unitPriceMinor: INT4_MAX },
      { name: 'B', quantity: 1, unitPriceMinor: INT4_MAX },
    ]);

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(result).toBe(4294967294n);
  });

  it('is exact beyond Number.MAX_SAFE_INTEGER: 420 items of quantity 10000 × int4 max price plus 1 minor unit', async () => {
    // Arrange: quantity is capped at MAX_ORDER_QUANTITY by order_items_quantity_max_check, so the overflow needs many
    // lines: MAX_LINE_COUNT × MAX_ORDER_QUANTITY × INT4_MAX exceeds Number.MAX_SAFE_INTEGER, and + 1 × 1 makes an odd
    // total above it, which a JS number cannot hold exactly.
    const MAX_LINE_COUNT = 420;
    const maxLines = Array.from({ length: MAX_LINE_COUNT }, (_unused, index) => ({
      name: `Line ${String(index + 1)}`,
      quantity: MAX_ORDER_QUANTITY,
      unitPriceMinor: INT4_MAX,
    }));
    const orderId = await createOrderWithItems([...maxLines, { name: 'One', quantity: 1, unitPriceMinor: 1 }]);

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(result).toBe(BigInt(MAX_LINE_COUNT) * BigInt(MAX_ORDER_QUANTITY) * BigInt(INT4_MAX) + 1n);
    expect(Number.isSafeInteger(Number(result))).toBe(false);
  });

  it('ignores current product price', async () => {
    // Arrange
    const orderId = await createOrderWithItems([{ name: 'A', quantity: 3, unitPriceMinor: 1000 }]);
    await testPrisma.product.updateMany({ data: { priceMinor: 5000 } });

    // Act
    const result = await getOrderTotalMinor(testPrisma, orderId);

    // Assert
    expect(result).toBe(3000n);
  });

  it('does not modify any data', async () => {
    // Arrange
    await seed(testPrisma);
    const before = await readFullSnapshot();

    // Act
    await getOrderTotalMinor(testPrisma, 1);

    // Assert
    expect(await readFullSnapshot()).toEqual(before);
  });
});
