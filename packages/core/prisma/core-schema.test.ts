import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { EVENT_TYPES, EVENT_VERSION, INT4_MAX, MAX_ORDER_QUANTITY } from '@orders/contracts';
import { CLOCK_SLACK_MS } from '../src/testing/timeouts/index.ts';
import { OrderStatus } from '../src/index.ts';
import { UnsafeTestDatabaseError } from '../src/testing/db/db-guard/index.ts';
import {
  prepareTestDatabase,
  testDatabaseUrl,
  testPrisma,
  toDbErrorInfo,
  truncateAll,
} from '../src/testing/db/index.ts';
import type { DbErrorInfo } from '../src/testing/db/index.ts';
import {
  captureDbError,
  checkViolation,
  foreignKeyViolation,
  restrictViolation,
  runNode,
  runPrismaCli,
  runTsx,
  runTsxAsConsumer,
  uniqueViolation,
} from '../src/testing/db/schema-helpers/index.ts';
import type {
  ColumnRow,
  ConstraintColumnsRow,
  ForeignKeyRow,
  DefinitionRow,
  IndexNameDefinitionRow,
} from '../src/testing/types.ts';
import { rejectionOf } from '../src/testing/rejection-of/index.ts';
import { UUID_V4 } from '../src/testing/http/index.ts';
import { ANNA, BORIS, insertUser } from '../src/testing/users/index.ts';
import { TEST_NOW } from '../src/testing/test-now/index.ts';
import { IDEMPOTENCY_KEY } from '../src/testing/order-helpers/index.ts';

// The request hash most rows are inserted with.
const HASH_A = 'hash-a';

// ---------------------------------------------------------------------------
// Migration №2 (spec §5): outbox_events, refresh_tokens, users.password_hash,
// orders.idempotency_key/request_hash + UNIQUE (user_id, idempotency_key), and the
// `@orders/core/testing` export. Stage-1 tables are covered in schema.test.ts.
// ---------------------------------------------------------------------------

/** gen_random_uuid() produces RFC 4122 version 4 UUIDs (lowercase as returned by PostgreSQL). */

const FAMILY_A = '11111111-1111-4111-8111-111111111111';
const FAMILY_B = '22222222-2222-4222-8222-222222222222';
const TOKEN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TOKEN_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TOKEN_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MISSING_UUID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const EXPIRES_AT = new Date('2027-01-08T10:00:00.000Z');
const OCCURRED_AT = TEST_NOW;

/** password_hash is plain text to the database; hashing is business-logic's job. */

// ---------------------------------------------------------------------------
// Expected errors (Prisma 7.10.1 + adapter-pg shapes, see stage-1 test report)
// ---------------------------------------------------------------------------

/** NOT NULL violations are provoked through raw SQL (Prisma's own validation would stop them earlier). */
function rawNotNullViolation(table: string, column: string): DbErrorInfo {
  return {
    prismaCode: 'P2010',
    kind: 'NullConstraintViolation',
    pgCode: '23502',
    constraint: undefined,
    pgMessage: `null value in column "${column}" of relation "${table}" violates not-null constraint`,
  };
}

// ---------------------------------------------------------------------------
// Arrange helpers and readers (real rows, real client)
// ---------------------------------------------------------------------------

async function createToken(
  id: string,
  userId: number,
  tokenHash: string,
  familyId: string = FAMILY_A,
  replacedById: string | null = null,
): Promise<void> {
  await testPrisma.refreshToken.create({
    data: { id, userId, familyId, tokenHash, expiresAt: EXPIRES_AT, replacedById },
  });
}

interface SchemaTokenRow {
  readonly id: string;
  readonly userId: number;
  readonly familyId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedById: string | null;
}

async function readTokens(): Promise<SchemaTokenRow[]> {
  return testPrisma.refreshToken.findMany({
    select: {
      id: true,
      userId: true,
      familyId: true,
      tokenHash: true,
      expiresAt: true,
      revokedAt: true,
      replacedById: true,
    },
    orderBy: { id: 'asc' },
  });
}

function token(id: string, userId: number, tokenHash: string, overrides: Partial<SchemaTokenRow> = {}): SchemaTokenRow {
  return {
    id,
    userId,
    familyId: FAMILY_A,
    tokenHash,
    expiresAt: EXPIRES_AT,
    revokedAt: null,
    replacedById: null,
    ...overrides,
  };
}

interface EventRow {
  readonly type: string;
  readonly version: number;
  readonly payload: unknown;
  readonly occurredAt: Date;
  readonly processedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
}

async function readEvents(): Promise<EventRow[]> {
  return testPrisma.outboxEvent.findMany({
    select: {
      type: true,
      version: true,
      payload: true,
      occurredAt: true,
      processedAt: true,
      attempts: true,
      lastError: true,
    },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
  });
}

function event(overrides: Partial<EventRow> = {}): EventRow {
  return {
    type: 'order.created',
    version: EVENT_VERSION,
    payload: { orderId: 1 },
    occurredAt: OCCURRED_AT,
    processedAt: null,
    attempts: 0,
    lastError: null,
    ...overrides,
  };
}

async function readOrderKeys(): Promise<{ id: number; userId: number; idempotencyKey: string; requestHash: string }[]> {
  return testPrisma.order.findMany({
    select: { id: true, userId: true, idempotencyKey: true, requestHash: true },
    orderBy: { id: 'asc' },
  });
}

async function readUserIds(): Promise<number[]> {
  const users = await testPrisma.user.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  return users.map((user) => user.id);
}

const tstz = { dataType: 'timestamp with time zone', udtName: 'timestamptz', precision: 6 } as const;
const int4 = { dataType: 'integer', udtName: 'int4', precision: null } as const;
const text = { dataType: 'text', udtName: 'text', precision: null } as const;
const uuid = { dataType: 'uuid', udtName: 'uuid', precision: null } as const;
const jsonb = { dataType: 'jsonb', udtName: 'jsonb', precision: null } as const;

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

// ---------------------------------------------------------------------------

describe('migration №2: physical schema of outbox_events and refresh_tokens (pg_catalog)', () => {
  it('columns have the spec types, nullability and defaults', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<ColumnRow[]>`
      SELECT table_name::text AS "table", column_name::text AS "column", data_type::text AS "dataType",
             udt_name::text AS "udtName", is_nullable::text AS nullable, column_default::text AS "columnDefault",
             datetime_precision::int AS precision
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name::text IN ('outbox_events', 'refresh_tokens')
      ORDER BY table_name::text COLLATE "C", column_name::text COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      { table: 'outbox_events', column: 'attempts', ...int4, nullable: 'NO', columnDefault: '0' },
      { table: 'outbox_events', column: 'id', ...uuid, nullable: 'NO', columnDefault: 'gen_random_uuid()' },
      { table: 'outbox_events', column: 'last_error', ...text, nullable: 'YES', columnDefault: null },
      {
        table: 'outbox_events',
        column: 'next_attempt_at',
        ...tstz,
        nullable: 'NO',
        columnDefault: 'clock_timestamp()',
      },
      { table: 'outbox_events', column: 'occurred_at', ...tstz, nullable: 'NO', columnDefault: 'clock_timestamp()' },
      { table: 'outbox_events', column: 'payload', ...jsonb, nullable: 'NO', columnDefault: null },
      { table: 'outbox_events', column: 'processed_at', ...tstz, nullable: 'YES', columnDefault: null },
      { table: 'outbox_events', column: 'request_id', ...text, nullable: 'YES', columnDefault: null },
      { table: 'outbox_events', column: 'type', ...text, nullable: 'NO', columnDefault: null },
      { table: 'outbox_events', column: 'version', ...int4, nullable: 'NO', columnDefault: '1' },
      { table: 'refresh_tokens', column: 'created_at', ...tstz, nullable: 'NO', columnDefault: 'clock_timestamp()' },
      { table: 'refresh_tokens', column: 'expires_at', ...tstz, nullable: 'NO', columnDefault: null },
      { table: 'refresh_tokens', column: 'family_id', ...uuid, nullable: 'NO', columnDefault: null },
      { table: 'refresh_tokens', column: 'id', ...uuid, nullable: 'NO', columnDefault: 'gen_random_uuid()' },
      { table: 'refresh_tokens', column: 'replaced_by_id', ...uuid, nullable: 'YES', columnDefault: null },
      { table: 'refresh_tokens', column: 'revoked_at', ...tstz, nullable: 'YES', columnDefault: null },
      { table: 'refresh_tokens', column: 'token_hash', ...text, nullable: 'NO', columnDefault: null },
      { table: 'refresh_tokens', column: 'user_id', ...int4, nullable: 'NO', columnDefault: null },
    ]);
  });

  it('primary keys are (id) on both tables', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<ConstraintColumnsRow[]>`
      SELECT c.conrelid::regclass::text AS "table", c.conname::text AS name,
             (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns
      FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype = 'p'
        AND c.conrelid::regclass::text IN ('outbox_events', 'refresh_tokens')
      ORDER BY c.conrelid::regclass::text COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      { table: 'outbox_events', name: 'outbox_events_pkey', columns: 'id' },
      { table: 'refresh_tokens', name: 'refresh_tokens_pkey', columns: 'id' },
    ]);
  });

  it('FKs: refresh_tokens.user_id → users ON DELETE CASCADE, replaced_by_id → refresh_tokens ON DELETE SET NULL', async () => {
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
      WHERE n.nspname = 'public' AND c.contype = 'f'
        AND c.conrelid::regclass::text IN ('outbox_events', 'refresh_tokens')
      ORDER BY c.conname COLLATE "C"`;

    // Assert: outbox_events has no FKs (events outlive the rows they describe).
    expect(rows).toEqual([
      {
        name: 'refresh_tokens_replaced_by_id_fkey',
        table: 'refresh_tokens',
        columns: 'replaced_by_id',
        references: 'refresh_tokens(id)',
        onDelete: 'n',
      },
      {
        name: 'refresh_tokens_user_id_fkey',
        table: 'refresh_tokens',
        columns: 'user_id',
        references: 'users(id)',
        onDelete: 'c',
      },
    ]);
  });

  it('hand-written CHECK constraints: exactly type/version/attempts/request_id on outbox_events, none on refresh_tokens', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<DefinitionRow[]>`
      SELECT c.conrelid::regclass::text AS "table", c.conname::text AS name, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype = 'c'
        AND c.conrelid::regclass::text IN ('outbox_events', 'refresh_tokens')
      ORDER BY c.conname COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      { table: 'outbox_events', name: 'outbox_events_attempts_check', definition: 'CHECK ((attempts >= 0))' },
      {
        table: 'outbox_events',
        name: 'outbox_events_request_id_check',
        definition: "CHECK ((request_id <> ''::text))",
      },
      {
        table: 'outbox_events',
        name: 'outbox_events_type_check',
        definition:
          "CHECK ((type = ANY (ARRAY['order.created'::text, 'order.status_changed'::text, 'product.price_changed'::text, 'product.created'::text])))",
      },
      { table: 'outbox_events', name: 'outbox_events_version_check', definition: 'CHECK ((version >= 1))' },
    ]);
  });

  it.each(['outbox_events_type_check', 'outbox_events_request_id_check'])(
    '%s is validated: the NOT VALID add was followed by VALIDATE CONSTRAINT',
    async (constraint) => {
      // Act
      const rows = await testPrisma.$queryRaw<{ name: string; isValidated: boolean }[]>`
        SELECT c.conname::text AS name, c.convalidated AS "isValidated"
        FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.contype = 'c' AND c.conname = ${constraint}`;

      // Assert
      expect(rows).toEqual([{ name: constraint, isValidated: true }]);
    },
  );

  it('indexes: partial unprocessed and processed indexes on outbox, UNIQUE token_hash, (user_id) and (family_id) on refresh_tokens', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<IndexNameDefinitionRow[]>`
      SELECT indexname::text AS name, indexdef AS definition
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename::text IN ('outbox_events', 'refresh_tokens')
      ORDER BY indexname::text COLLATE "C"`;

    // Assert
    expect(rows).toEqual([
      {
        name: 'outbox_events_pkey',
        definition: 'CREATE UNIQUE INDEX outbox_events_pkey ON public.outbox_events USING btree (id)',
      },
      {
        name: 'outbox_events_processed_at_idx',
        definition:
          'CREATE INDEX outbox_events_processed_at_idx ON public.outbox_events USING btree (processed_at) WHERE (processed_at IS NOT NULL)',
      },
      {
        name: 'outbox_events_unprocessed_idx',
        definition:
          'CREATE INDEX outbox_events_unprocessed_idx ON public.outbox_events USING btree (occurred_at, id) WHERE (processed_at IS NULL)',
      },
      {
        name: 'refresh_tokens_family_id_idx',
        definition: 'CREATE INDEX refresh_tokens_family_id_idx ON public.refresh_tokens USING btree (family_id)',
      },
      {
        name: 'refresh_tokens_pkey',
        definition: 'CREATE UNIQUE INDEX refresh_tokens_pkey ON public.refresh_tokens USING btree (id)',
      },
      {
        name: 'refresh_tokens_token_hash_key',
        definition:
          'CREATE UNIQUE INDEX refresh_tokens_token_hash_key ON public.refresh_tokens USING btree (token_hash)',
      },
      {
        name: 'refresh_tokens_user_id_idx',
        definition: 'CREATE INDEX refresh_tokens_user_id_idx ON public.refresh_tokens USING btree (user_id)',
      },
    ]);
  });

  it.each([
    ['outbox_events_unprocessed_idx', '(processed_at IS NULL)'],
    ['outbox_events_processed_at_idx', '(processed_at IS NOT NULL)'],
  ])('the partial index %s has exactly the predicate %s (pg_index.indpred)', async (index, predicate) => {
    // Act
    const rows = await testPrisma.$queryRaw<{ predicate: string | null; unique: boolean }[]>`
      SELECT pg_get_expr(i.indpred, i.indrelid) AS predicate, i.indisunique AS "unique"
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ${index}`;

    // Assert
    expect(rows).toEqual([{ predicate, unique: false }]);
  });
});

// ---------------------------------------------------------------------------

describe('outbox_events: defaults and payload', () => {
  it('a row with only type and payload gets a v4 uuid, version 1, attempts 0, occurred_at and next_attempt_at now(), nothing processed, no request id', async () => {
    // Arrange
    const before = Date.now();

    // Act
    const created = await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: { orderId: 7 } } });

    // Assert
    const stored = await testPrisma.outboxEvent.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.id).toMatch(UUID_V4);
    expect(Math.abs(stored.occurredAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect(Math.abs(stored.nextAttemptAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect({ ...stored, id: 'checked', occurredAt: 'checked', nextAttemptAt: 'checked' }).toEqual({
      id: 'checked',
      type: 'order.created',
      version: EVENT_VERSION,
      payload: { orderId: 7 },
      occurredAt: 'checked',
      nextAttemptAt: 'checked',
      processedAt: null,
      attempts: 0,
      lastError: null,
      requestId: null,
    });
  });

  it('every inserted event gets its own id', async () => {
    // Act
    const first = await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: {} } });
    const second = await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: {} } });

    // Assert
    expect(second.id).not.toBe(first.id);
    const stored = await testPrisma.outboxEvent.findMany({ select: { id: true } });
    expect(stored.map(({ id }) => id).toSorted()).toEqual([first.id, second.id].toSorted());
  });

  it('payload is jsonb: nested objects, arrays, unicode and large integers round-trip exactly', async () => {
    // Arrange
    const payload = {
      orderId: INT4_MAX,
      userId: 1,
      totalMinor: 9007199254740991,
      items: [{ productId: 1, quantity: MAX_ORDER_QUANTITY, unitPriceMinor: 0 }],
      // Non-ASCII on purpose: Cyrillic, an emoji and guillemets must round-trip through jsonb unchanged.
      note: 'Клавиатура ⌨️ «Pro»',
      nested: { empty: [], flag: true, nothing: null },
    };

    // Act
    await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload, occurredAt: OCCURRED_AT } });

    // Assert
    expect(await readEvents()).toEqual([event({ payload })]);
  });
});

describe('outbox_events: CHECK constraints', () => {
  it.each(EVENT_TYPES)('accepts type %s', async (type) => {
    // Act
    await testPrisma.outboxEvent.create({ data: { type, payload: { orderId: 1 }, occurredAt: OCCURRED_AT } });

    // Assert
    expect(await readEvents()).toEqual([event({ type })]);
  });

  it.each([
    'order.cancelled',
    'ORDER.CREATED',
    'order.created ',
    'order_created',
    'product.deleted',
    'product.created ',
    '',
  ])('rejects type %j with outbox_events_type_check; table stays empty', async (type) => {
    // Act
    const error = await captureDbError(testPrisma.outboxEvent.create({ data: { type, payload: { orderId: 1 } } }));

    // Assert
    expect(error).toEqual(checkViolation('outbox_events', 'outbox_events_type_check'));
    expect(await readEvents()).toEqual([]);
  });

  it.each([1, 2, INT4_MAX])('accepts boundary version %i', async (version) => {
    // Act
    await testPrisma.outboxEvent.create({
      data: { type: 'order.created', version, payload: { orderId: 1 }, occurredAt: OCCURRED_AT },
    });

    // Assert
    expect(await readEvents()).toEqual([event({ version })]);
  });

  it.each([0, -1])('rejects version %i with outbox_events_version_check; table stays empty', async (version) => {
    // Act
    const error = await captureDbError(
      testPrisma.outboxEvent.create({ data: { type: 'order.created', version, payload: { orderId: 1 } } }),
    );

    // Assert
    expect(error).toEqual(checkViolation('outbox_events', 'outbox_events_version_check'));
    expect(await readEvents()).toEqual([]);
  });

  it.each([0, 1, INT4_MAX])('accepts boundary attempts %i', async (attempts) => {
    // Act
    await testPrisma.outboxEvent.create({
      data: { type: 'order.created', attempts, payload: { orderId: 1 }, occurredAt: OCCURRED_AT },
    });

    // Assert
    expect(await readEvents()).toEqual([event({ attempts })]);
  });

  it.each(['r', 'req-42'])('accepts request_id %j (shortest and a usual one) and stores it', async (requestId) => {
    // Act
    await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: { orderId: 1 }, requestId } });

    // Assert
    expect(await testPrisma.outboxEvent.findMany({ select: { requestId: true } })).toEqual([{ requestId }]);
  });

  it('rejects an empty request_id with outbox_events_request_id_check; table stays empty', async () => {
    // Act
    const error = await captureDbError(
      testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: { orderId: 1 }, requestId: '' } }),
    );

    // Assert
    expect(error).toEqual(checkViolation('outbox_events', 'outbox_events_request_id_check'));
    expect(await readEvents()).toEqual([]);
  });

  it('rejects attempts -1 with outbox_events_attempts_check; table stays empty', async () => {
    // Act
    const error = await captureDbError(
      testPrisma.outboxEvent.create({ data: { type: 'order.created', attempts: -1, payload: { orderId: 1 } } }),
    );

    // Assert
    expect(error).toEqual(checkViolation('outbox_events', 'outbox_events_attempts_check'));
    expect(await readEvents()).toEqual([]);
  });

  it.each([
    { change: { attempts: -1 }, constraint: 'outbox_events_attempts_check' },
    { change: { version: 0 }, constraint: 'outbox_events_version_check' },
    { change: { type: 'order.deleted' }, constraint: 'outbox_events_type_check' },
  ])('rejects update to $change and keeps the original row', async ({ change, constraint }) => {
    // Arrange
    const created = await testPrisma.outboxEvent.create({
      data: { type: 'order.created', version: 2, attempts: 3, payload: { orderId: 1 }, occurredAt: OCCURRED_AT },
    });

    // Act
    const error = await captureDbError(testPrisma.outboxEvent.update({ where: { id: created.id }, data: change }));

    // Assert
    expect(error).toEqual(checkViolation('outbox_events', constraint));
    expect(await readEvents()).toEqual([event({ version: 2, attempts: 3 })]);
  });

  it('accepts the worker update: attempts back to 0 boundary, processed_at and last_error set', async () => {
    // Arrange
    const created = await testPrisma.outboxEvent.create({
      data: { type: 'order.created', attempts: 3, payload: { orderId: 1 }, occurredAt: OCCURRED_AT },
    });
    const processedAt = new Date('2026-12-09T10:00:05.000Z');

    // Act
    await testPrisma.outboxEvent.update({
      where: { id: created.id },
      data: { attempts: 0, processedAt, lastError: 'timeout' },
    });

    // Assert
    expect(await readEvents()).toEqual([event({ attempts: 0, processedAt, lastError: 'timeout' })]);
  });

  it.each([
    { column: 'type', insert: () => testPrisma.$executeRaw`INSERT INTO outbox_events (payload) VALUES ('{}'::jsonb)` },
    {
      column: 'payload',
      insert: () => testPrisma.$executeRaw`INSERT INTO outbox_events (type) VALUES ('order.created')`,
    },
    {
      column: 'version',
      insert: () =>
        testPrisma.$executeRaw`INSERT INTO outbox_events (type, payload, version) VALUES ('order.created', '{}'::jsonb, NULL)`,
    },
    {
      column: 'attempts',
      insert: () =>
        testPrisma.$executeRaw`INSERT INTO outbox_events (type, payload, attempts) VALUES ('order.created', '{}'::jsonb, NULL)`,
    },
    {
      column: 'occurred_at',
      insert: () =>
        testPrisma.$executeRaw`INSERT INTO outbox_events (type, payload, occurred_at) VALUES ('order.created', '{}'::jsonb, NULL)`,
    },
  ])('rejects NULL $column (NOT NULL, not only a default); table stays empty', async ({ column, insert }) => {
    // Act
    const error = await captureDbError(insert());

    // Assert
    expect(error).toEqual(rawNotNullViolation('outbox_events', column));
    expect(await readEvents()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe('refresh_tokens: defaults, uniqueness and foreign keys', () => {
  it('a token gets a v4 uuid, created_at now(), not revoked and not replaced by default', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const before = Date.now();

    // Act
    const created = await testPrisma.refreshToken.create({
      data: { userId, familyId: FAMILY_A, tokenHash: 'hash-1', expiresAt: EXPIRES_AT },
    });

    // Assert
    const stored = await testPrisma.refreshToken.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.id).toMatch(UUID_V4);
    expect(Math.abs(stored.createdAt.getTime() - before)).toBeLessThanOrEqual(CLOCK_SLACK_MS);
    expect({ ...stored, id: 'checked', createdAt: 'checked' }).toEqual({
      id: 'checked',
      userId,
      familyId: FAMILY_A,
      tokenHash: 'hash-1',
      expiresAt: EXPIRES_AT,
      createdAt: 'checked',
      revokedAt: null,
      replacedById: null,
    });
  });

  it('rejects a duplicate token_hash with refresh_tokens_token_hash_key, even for another user and family', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const boris = await insertUser(BORIS.email, BORIS.email);
    await createToken(TOKEN_A, anna, 'same-hash');

    // Act
    const error = await captureDbError(createToken(TOKEN_B, boris, 'same-hash', FAMILY_B));

    // Assert
    expect(error).toEqual(uniqueViolation('refresh_tokens_token_hash_key'));
    expect(await readTokens()).toEqual([token(TOKEN_A, anna, 'same-hash')]);
  });

  it('accepts different token hashes in one family of one user', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    await createToken(TOKEN_A, anna, HASH_A);
    await createToken(TOKEN_B, anna, 'hash-b');

    // Assert
    expect(await readTokens()).toEqual([token(TOKEN_A, anna, HASH_A), token(TOKEN_B, anna, 'hash-b')]);
  });

  it('token_hash uniqueness is exact text: hashes differing only in case are distinct', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    await createToken(TOKEN_A, anna, 'abcdef');
    await createToken(TOKEN_B, anna, 'ABCDEF');

    // Assert
    expect(await readTokens()).toEqual([token(TOKEN_A, anna, 'abcdef'), token(TOKEN_B, anna, 'ABCDEF')]);
  });

  it.each([0, -1, 2, INT4_MAX])('rejects a token for non-existent user id %i; tokens stay empty', async (userId) => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    const error = await captureDbError(createToken(TOKEN_A, userId, HASH_A));

    // Assert
    expect(error).toEqual(foreignKeyViolation('refresh_tokens', 'refresh_tokens_user_id_fkey'));
    expect(await readTokens()).toEqual([]);
    expect(await readUserIds()).toEqual([anna]);
  });

  it('rejects replaced_by_id pointing at a non-existent token', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    const error = await captureDbError(createToken(TOKEN_A, anna, HASH_A, FAMILY_A, MISSING_UUID));

    // Assert
    expect(error).toEqual(foreignKeyViolation('refresh_tokens', 'refresh_tokens_replaced_by_id_fkey'));
    expect(await readTokens()).toEqual([]);
  });

  it('rotation link: replaced_by_id may point at the next token of the family', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const revokedAt = new Date('2026-12-10T10:00:00.000Z');
    await createToken(TOKEN_B, anna, 'hash-b');

    // Act
    await testPrisma.refreshToken.create({
      data: {
        id: TOKEN_A,
        userId: anna,
        familyId: FAMILY_A,
        tokenHash: HASH_A,
        expiresAt: EXPIRES_AT,
        revokedAt,
        replacedById: TOKEN_B,
      },
    });

    // Assert
    expect(await readTokens()).toEqual([
      token(TOKEN_A, anna, HASH_A, { revokedAt, replacedById: TOKEN_B }),
      token(TOKEN_B, anna, 'hash-b'),
    ]);
  });

  it('deleting the replacement token sets replaced_by_id of its predecessor to NULL (ON DELETE SET NULL)', async () => {
    // Arrange: A → B in family A, C is unrelated.
    const anna = await insertUser(ANNA.email, ANNA.email);
    await createToken(TOKEN_B, anna, 'hash-b');
    await createToken(TOKEN_A, anna, HASH_A, FAMILY_A, TOKEN_B);
    await createToken(TOKEN_C, anna, 'hash-c', FAMILY_B);

    // Act
    await testPrisma.refreshToken.delete({ where: { id: TOKEN_B } });

    // Assert
    expect(await readTokens()).toEqual([
      token(TOKEN_A, anna, HASH_A),
      token(TOKEN_C, anna, 'hash-c', { familyId: FAMILY_B }),
    ]);
  });

  it('deleting a user cascades to all of their tokens (incl. a rotation chain), not to other users', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const boris = await insertUser(BORIS.email, BORIS.email);
    await createToken(TOKEN_B, anna, 'hash-b');
    await createToken(TOKEN_A, anna, HASH_A, FAMILY_A, TOKEN_B);
    await createToken(TOKEN_C, boris, 'hash-c', FAMILY_B);

    // Act
    await testPrisma.user.delete({ where: { id: anna } });

    // Assert
    expect(await readTokens()).toEqual([token(TOKEN_C, boris, 'hash-c', { familyId: FAMILY_B })]);
    expect(await readUserIds()).toEqual([boris]);
  });

  it('a user with orders still cannot be deleted; their tokens survive the rolled-back cascade', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    await testPrisma.order.create({ data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash' } });
    await createToken(TOKEN_A, anna, HASH_A);

    // Act
    const error = await captureDbError(testPrisma.user.delete({ where: { id: anna } }));

    // Assert
    expect(error).toEqual(restrictViolation('users', 'orders_user_id_fkey', 'orders'));
    expect(await readUserIds()).toEqual([anna]);
    expect(await readTokens()).toEqual([token(TOKEN_A, anna, HASH_A)]);
  });

  it.each([
    {
      column: 'user_id',
      insert: () =>
        testPrisma.$executeRaw`INSERT INTO refresh_tokens (family_id, token_hash, expires_at) VALUES (${FAMILY_A}::uuid, 'h', now())`,
    },
    {
      column: 'family_id',
      insert: (userId: number) =>
        testPrisma.$executeRaw`INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (${userId}, 'h', now())`,
    },
    {
      column: 'token_hash',
      insert: (userId: number) =>
        testPrisma.$executeRaw`INSERT INTO refresh_tokens (user_id, family_id, expires_at) VALUES (${userId}, ${FAMILY_A}::uuid, now())`,
    },
    {
      column: 'expires_at',
      insert: (userId: number) =>
        testPrisma.$executeRaw`INSERT INTO refresh_tokens (user_id, family_id, token_hash) VALUES (${userId}, ${FAMILY_A}::uuid, 'h')`,
    },
  ])('rejects a token without $column (NOT NULL); tokens stay empty', async ({ column, insert }) => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    const error = await captureDbError(insert(anna));

    // Assert
    expect(error).toEqual(rawNotNullViolation('refresh_tokens', column));
    expect(await readTokens()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe('orders: idempotency key UNIQUE (user_id, idempotency_key)', () => {
  it('rejects the same key twice for one user (whatever the request hash) with orders_user_id_idempotency_key_key', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const original = await testPrisma.order.create({
      data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-1' },
    });

    // Act
    const error = await captureDbError(
      testPrisma.order.create({ data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-2' } }),
    );

    // Assert
    expect(error).toEqual(uniqueViolation('orders_user_id_idempotency_key_key'));
    expect(await readOrderKeys()).toEqual([
      { id: original.id, userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-1' },
    ]);
  });

  it('accepts the same key for another user', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const boris = await insertUser(BORIS.email, BORIS.email);
    const first = await testPrisma.order.create({
      data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-1' },
    });

    // Act
    const second = await testPrisma.order.create({
      data: { userId: boris, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-1' },
    });

    // Assert
    expect(await readOrderKeys()).toEqual([
      { id: first.id, userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-1' },
      { id: second.id, userId: boris, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'hash-1' },
    ]);
  });

  it('accepts different keys for one user, including keys differing only in case', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    const lower = await testPrisma.order.create({
      data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'h' },
    });
    const upper = await testPrisma.order.create({ data: { userId: anna, idempotencyKey: 'KEY-1', requestHash: 'h' } });
    const other = await testPrisma.order.create({ data: { userId: anna, idempotencyKey: 'key-2', requestHash: 'h' } });

    // Assert
    expect(await readOrderKeys()).toEqual([
      { id: lower.id, userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'h' },
      { id: upper.id, userId: anna, idempotencyKey: 'KEY-1', requestHash: 'h' },
      { id: other.id, userId: anna, idempotencyKey: 'key-2', requestHash: 'h' },
    ]);
  });

  it('rejects an update that makes two orders of one user share a key; both orders keep their keys', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const first = await testPrisma.order.create({
      data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'h1' },
    });
    const second = await testPrisma.order.create({
      data: { userId: anna, idempotencyKey: 'key-2', requestHash: 'h2' },
    });

    // Act
    const error = await captureDbError(
      testPrisma.order.update({ where: { id: second.id }, data: { idempotencyKey: IDEMPOTENCY_KEY } }),
    );

    // Assert
    expect(error).toEqual(uniqueViolation('orders_user_id_idempotency_key_key'));
    expect(await readOrderKeys()).toEqual([
      { id: first.id, userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'h1' },
      { id: second.id, userId: anna, idempotencyKey: 'key-2', requestHash: 'h2' },
    ]);
  });

  it('the composite key is reachable through Prisma as findUnique({ userId_idempotencyKey })', async () => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);
    const boris = await insertUser(BORIS.email, BORIS.email);
    await testPrisma.order.create({
      data: { userId: anna, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'anna-hash' },
    });
    const borisOrder = await testPrisma.order.create({
      data: { userId: boris, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'boris-hash' },
    });

    // Act
    const found = await testPrisma.order.findUnique({
      where: { userId_idempotencyKey: { userId: boris, idempotencyKey: IDEMPOTENCY_KEY } },
      select: { id: true, requestHash: true, status: true },
    });

    // Assert
    expect(found).toEqual({ id: borisOrder.id, requestHash: 'boris-hash', status: OrderStatus.CREATED });
  });

  it.each([
    {
      table: 'orders',
      column: 'idempotency_key',
      insert: (userId: number) =>
        testPrisma.$executeRaw`INSERT INTO orders (user_id, request_hash, updated_at) VALUES (${userId}, 'h', now())`,
    },
    {
      table: 'orders',
      column: 'request_hash',
      insert: (userId: number) =>
        testPrisma.$executeRaw`INSERT INTO orders (user_id, idempotency_key, updated_at) VALUES (${userId}, 'k', now())`,
    },
    {
      table: 'users',
      column: 'password_hash',
      insert: () => testPrisma.$executeRaw`INSERT INTO users (email, name) VALUES (${BORIS.email}, ${BORIS.name})`,
    },
  ])('rejects a row without $column in $table (NOT NULL); nothing is written', async ({ table, column, insert }) => {
    // Arrange
    const anna = await insertUser(ANNA.email, ANNA.email);

    // Act
    const error = await captureDbError(insert(anna));

    // Assert
    expect(error).toEqual(rawNotNullViolation(table, column));
    expect(await readUserIds()).toEqual([anna]);
    expect(await readOrderKeys()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe('@orders/core/testing: truncateAll', () => {
  it('empties all 7 tables and restarts identities at 1', async () => {
    // Arrange: one row in every table, sequences advanced.
    const anna = await insertUser(ANNA.email, ANNA.email);
    await insertUser(BORIS.email, BORIS.email);
    const product = await testPrisma.product.create({ data: { name: 'Mouse', priceMinor: 199000 } });
    await testPrisma.order.create({
      data: {
        userId: anna,
        idempotencyKey: IDEMPOTENCY_KEY,
        requestHash: 'h',
        items: { create: [{ productId: product.id, quantity: 1, unitPriceMinor: 199000 }] },
        statusHistory: { create: [{ toStatus: OrderStatus.CREATED }] },
      },
    });
    await createToken(TOKEN_A, anna, HASH_A);
    await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: { orderId: 1 } } });

    // Act
    await truncateAll();

    // Assert
    const counts = await testPrisma.$queryRaw<{ table: string; rows: bigint }[]>`
      SELECT 'users' AS "table", count(*) AS rows FROM users
      UNION ALL SELECT 'products', count(*) FROM products
      UNION ALL SELECT 'orders', count(*) FROM orders
      UNION ALL SELECT 'order_items', count(*) FROM order_items
      UNION ALL SELECT 'order_status_history', count(*) FROM order_status_history
      UNION ALL SELECT 'outbox_events', count(*) FROM outbox_events
      UNION ALL SELECT 'refresh_tokens', count(*) FROM refresh_tokens`;
    expect(counts).toEqual([
      { table: 'users', rows: 0n },
      { table: 'products', rows: 0n },
      { table: 'orders', rows: 0n },
      { table: 'order_items', rows: 0n },
      { table: 'order_status_history', rows: 0n },
      { table: 'outbox_events', rows: 0n },
      { table: 'refresh_tokens', rows: 0n },
    ]);
    expect(await insertUser('again@example.com', 'again@example.com')).toBe(1);
  });

  it('covers every table of the live schema, so a table added later cannot be forgotten', async () => {
    // Arrange: rows in the tables without a serial id too (their rows would survive a stale TRUNCATE list).
    const anna = await insertUser(ANNA.email, ANNA.email);
    await createToken(TOKEN_A, anna, HASH_A);
    await testPrisma.outboxEvent.create({ data: { type: 'order.created', payload: {} } });

    // Act
    await truncateAll();

    // Assert: every public base table except _prisma_migrations, read from the catalog, is empty.
    const tables = await testPrisma.$queryRaw<{ name: string }[]>`
      SELECT table_name::text AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name::text <> '_prisma_migrations'
      ORDER BY table_name::text COLLATE "C"`;
    const counts = await Promise.all(
      tables.map(async ({ name }) => {
        const rows = await testPrisma.$queryRawUnsafe<{ rows: bigint }[]>(`SELECT count(*) AS rows FROM "${name}"`);
        return { table: name, rows: rows[0]?.rows };
      }),
    );
    expect(counts).toEqual([
      { table: 'order_items', rows: 0n },
      { table: 'order_status_history', rows: 0n },
      { table: 'orders', rows: 0n },
      { table: 'outbox_events', rows: 0n },
      { table: 'products', rows: 0n },
      { table: 'refresh_tokens', rows: 0n },
      { table: 'users', rows: 0n },
    ]);
  });
});

describe('@orders/core/testing: package export (consumer seam)', () => {
  it('the db testing barrel (src/testing/db) exports exactly its documented runtime API', async () => {
    // Act
    const entry = await import('../src/testing/db/index.ts');

    // Assert (DbErrorInfo is a type and has no runtime key)
    expect(Object.keys(entry).toSorted()).toEqual([
      'databaseUrlOnPort',
      'prepareTestDatabase',
      'testDatabaseUrl',
      'testPrisma',
      'toDbErrorInfo',
      'truncateAll',
      'unreachableDatabaseUrl',
    ]);
  });

  it('package "exports": testing → src/testing/index.ts, testing/prepare → src/testing/prepare.ts, testing/global-setup → src/testing/global-setup.ts; other internals are not exported', () => {
    // Arrange: Node's own resolver via package self-reference.
    const script = `
      const resolve = (specifier) => {
        try { return import.meta.resolve(specifier); } catch (error) { return error.code; }
      };
      console.log(JSON.stringify([
        resolve('@orders/core/testing'),
        resolve('@orders/core/testing/prepare'),
        resolve('@orders/core/testing/global-setup'),
        resolve('@orders/core'),
        resolve('@orders/core/testing/db/db-guard/index.ts'),
        resolve('@orders/core/testing/db/truncate/index.ts'),
        resolve('@orders/core/src/testing/index.ts'),
        resolve('@orders/core/src/testing/prepare.ts'),
      ]));`;

    // Act
    const run = runNode(['--input-type=module', '--eval', script]);

    // Assert
    expect(run.status, run.output).toBe(0);
    const resolved: unknown = JSON.parse(run.output.trim().split('\n')[0] ?? '');
    expect(resolved).toEqual([
      new URL('../src/testing/index.ts', import.meta.url).href,
      new URL('../src/testing/prepare.ts', import.meta.url).href,
      new URL('../src/testing/global-setup.ts', import.meta.url).href,
      new URL('../src/index.ts', import.meta.url).href,
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
      'ERR_PACKAGE_PATH_NOT_EXPORTED',
    ]);
  });

  it('a fresh consumer process imports @orders/core/testing by name, is on orders_test and has DATABASE_URL redirected', () => {
    // Arrange: the child starts with DATABASE_URL from .env (dev DB), like any consumer before importing.
    const script = `
      const testing = await import('@orders/core/testing');
      const rows = await testing.testPrisma.$queryRaw\`SELECT current_database()::text AS db\`;
      console.log(JSON.stringify({
        keys: Object.keys(testing).sort(),
        rows,
        databaseUrlIsTestUrl: process.env.DATABASE_URL === testing.testDatabaseUrl,
      }));
      await testing.testPrisma.$disconnect();`;

    // Act
    const run = runTsxAsConsumer(['--input-type=module', '--eval', script]);

    // Assert
    expect(run.status, run.output).toBe(0);
    const reported: unknown = JSON.parse(run.output.trim().split('\n')[0] ?? '');
    expect(reported).toEqual({
      keys: [
        'ANNA',
        'BODY_LIMIT_BYTES',
        'BORIS',
        'CACHE_UNAVAILABLE_MESSAGE',
        'DATABASE_UNAVAILABLE_DETAIL',
        'EXAMPLE_REQUEST_ID',
        'FAKE_DATABASE_URL',
        'FAKE_REDIS_URL',
        'FIXTURE_PASSWORD_HASH',
        'FORCED_EXIT_MESSAGE',
        'GLOBAL_BUCKET',
        'INJECT_CLIENT_IP',
        'INVALID_ENV_HEADER',
        'JSON_CONTENT',
        'JSON_CONTENT_TYPE',
        'LEVEL_DEBUG',
        'LEVEL_ERROR',
        'LEVEL_INFO',
        'LEVEL_WARN',
        'LOCAL_REDIS_URL',
        'PAGE_CURSOR_JSON',
        'PAGE_LIMIT_JSON',
        'PROBLEM_CONTENT_TYPE',
        'PROBLEM_JSON',
        'PROBLEM_TYPE',
        'ProblemIssues',
        'RATE_LIMITED_DETAIL',
        'RATE_LIMIT_KEY_PREFIX',
        'RATE_LIMIT_UNAVAILABLE_MESSAGE',
        'RAW_REFRESH_TOKEN',
        'SECONDS_PER_DAY',
        'SECONDS_PER_HOUR',
        'SERVICE_UNAVAILABLE_CODE',
        'SHUTTING_DOWN_MESSAGE',
        'STATEMENT_TIMEOUT_MESSAGE',
        'TEST_CLI_TIMEOUT_MS',
        'TEST_LOCK_HELD_PAST_TRANSACTION_MS',
        'TEST_LOCK_HOLD_LIMIT_MS',
        'TEST_NOW',
        'TEST_POLL_MS',
        'TEST_PROCESS_WAIT_MS',
        'TEST_PROXY_IP',
        'TEST_RACE_MS',
        'TEST_ROUTE_PREFIX',
        'TEST_SCALED_STATEMENT_TIMEOUT_MS',
        'TEST_SCALED_TRANSACTION_TIMEOUT_MS',
        'TEST_STATEMENT_TIMEOUT_MS',
        'TEST_TX_TIMEOUT_MS',
        'TEST_UNTHROTTLED_RATE_LIMIT',
        'TEST_WAIT_MS',
        'UNAUTHORIZED_PROBLEM',
        'UUID_V4',
        'attachOpenApiGuard',
        'bodyOf',
        'canBind',
        'compareReadmeWithRoutes',
        'compareReadmeWithSchema',
        'configErrorMessage',
        'createLogSink',
        'createTracker',
        'databaseAnswerOf',
        'deferred',
        'documentFileDrift',
        'envNamesOf',
        'expectNoOpenApiViolations',
        'expectProblem',
        'expectUnauthorizedProblem',
        'expectedDatabaseUnavailable',
        'expectedSha256Hex',
        'fixedUuid',
        'flushTestRedis',
        'freePort',
        'fulfilledValue',
        'hasExited',
        'insertOrder',
        'insertUser',
        'isLogLine',
        'issuePaths',
        'issuePathsOf',
        'keysExceptRateLimits',
        'killIfRunning',
        'lockGateOf',
        'lockWaitersBehind',
        'loggedServiceDeps',
        'openApiExampleFailures',
        'openApiProblems',
        'openApiSchemaGaps',
        'openTestRedis',
        'parseLogLines',
        'pollFor',
        'prepareTestDatabase',
        'prepareTestRedis',
        'raceBehindUserDeletion',
        'readEnvExample',
        'readmeDefaults',
        'readmeEndpoints',
        'rejectionOf',
        'routeCollector',
        'routeKey',
        'seed',
        'stableLogLine',
        'startServiceProcess',
        'takeOpenApiViolations',
        'testDatabaseUrl',
        'testPrisma',
        'testRedisUrl',
        'testServiceDeps',
        'toDbErrorInfo',
        'toOpenApiPath',
        'truncateAll',
        'unreachableDatabaseUrl',
        'unreachableRedisUrl',
        'waitForHealth',
        'waitForLockWaiters',
        'waitForRedisReady',
        'waitUntil',
        'withProductRowLocked',
        'withTimeout',
      ],
      rows: [{ db: 'orders_test' }],
      databaseUrlIsTestUrl: true,
    });
  });
});

describe('@orders/core/testing: prepareTestDatabase', () => {
  it('@orders/core/testing/prepare loads without the generated Prisma client (usable before prisma generate)', () => {
    // Arrange: a Node resolve hook makes any import of the generated client fail loudly in the child.
    const script = `
      import { registerHooks } from 'node:module';
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier.includes('generated/prisma')) {
            throw new Error('generated client imported: ' + specifier);
          }
          return nextResolve(specifier, context);
        },
      });
      const prepare = await import('@orders/core/testing/prepare');
      console.log(JSON.stringify({ keys: Object.keys(prepare).sort(), type: typeof prepare.prepareTestDatabase }));`;

    // Act
    const run = runNode(['--input-type=module', '--eval', script]);

    // Assert
    expect(run.status, run.output).toBe(0);
    const reported: unknown = JSON.parse(run.output.trim().split('\n')[0] ?? '');
    expect(reported).toEqual({ keys: ['prepareTestDatabase', 'prepareTestRedis'], type: 'function' });
  });

  it('refuses end-to-end when DATABASE_URL has the same database name as TEST_DATABASE_URL; no Prisma command runs', () => {
    // Arrange: runTsx gives the child DATABASE_URL = TEST_DATABASE_URL (…/orders_test), so the dev URL snapshot
    // in testing/db/test-env/ is the test database itself.
    const script = `
      const { prepareTestDatabase } = await import('@orders/core/testing/prepare');
      try {
        await prepareTestDatabase();
        console.log(JSON.stringify({ outcome: 'prepared' }));
      } catch (error) {
        console.log(JSON.stringify({ outcome: 'refused', name: error.name, message: error.message }));
      }`;

    // Act
    const run = runTsx(['--input-type=module', '--eval', script]);

    // Assert
    expect(run.status, run.output).toBe(0);
    const reported: unknown = JSON.parse(run.output.trim().split('\n')[0] ?? '');
    expect(reported).toEqual({
      outcome: 'refused',
      name: 'UnsafeTestDatabaseError',
      message: 'TEST_DATABASE_URL and DATABASE_URL point at the same database name "orders_test"',
    });
    // prisma generate / migrate deploy (stdio inherited) would print these banners.
    expect(run.output).not.toContain('Prisma schema loaded');
    expect(run.output).not.toContain('Loaded Prisma config');
  });

  it('works after the testing entry redirected DATABASE_URL, applies nothing destructive and leaves data intact', async () => {
    // Arrange: this worker already imported the entry, so process.env.DATABASE_URL === TEST_DATABASE_URL here.
    expect(process.env['DATABASE_URL']).toBe(testDatabaseUrl);
    const anna = await insertUser(ANNA.email, ANNA.email);
    await createToken(TOKEN_A, anna, HASH_A);

    // Act
    await prepareTestDatabase();

    // Assert
    expect(await readUserIds()).toEqual([anna]);
    expect(await readTokens()).toEqual([token(TOKEN_A, anna, HASH_A)]);
    const status = runPrismaCli(['migrate', 'status']);
    expect(status.status, status.output).toBe(0);
    expect(status.output).toContain('Database schema is up to date!');
  });

  it('refuses a TEST_DATABASE_URL whose database name does not end with _test, before connecting', async () => {
    // Arrange
    const unsafeUrl = new URL(testDatabaseUrl);
    unsafeUrl.pathname = '/orders';
    process.env['TEST_DATABASE_URL'] = unsafeUrl.href;

    try {
      // Act
      const error = await rejectionOf(prepareTestDatabase());

      // Assert
      expect(error).toBeInstanceOf(UnsafeTestDatabaseError);
      expect(error).toHaveProperty(
        'message',
        'TEST_DATABASE_URL points at database "orders", whose name does not end with "_test"',
      );
    } finally {
      process.env['TEST_DATABASE_URL'] = testDatabaseUrl;
    }
  });

  it('refuses when TEST_DATABASE_URL is not set', async () => {
    // Arrange
    delete process.env['TEST_DATABASE_URL'];

    try {
      // Act
      const error = await rejectionOf(prepareTestDatabase());

      // Assert
      expect(error).toEqual(new Error('TEST_DATABASE_URL is not set (expected in packages/core/.env)'));
    } finally {
      process.env['TEST_DATABASE_URL'] = testDatabaseUrl;
    }
  });
});

describe('@orders/core/testing: toDbErrorInfo', () => {
  it('toDbErrorInfo refuses anything that is not a PrismaClientKnownRequestError and keeps it as cause', () => {
    // Arrange
    const notPrisma = new TypeError('not a db error');

    // Act
    const thrown = ((): unknown => {
      try {
        return toDbErrorInfo(notPrisma);
      } catch (error: unknown) {
        return error;
      }
    })();

    // Assert
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toHaveProperty('message', 'Expected a PrismaClientKnownRequestError');
    expect(thrown).toHaveProperty('cause', notPrisma);
  });
});
