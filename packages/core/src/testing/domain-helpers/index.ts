import { ZodError } from 'zod';
import { EVENT_VERSION, INT4_MAX } from '@orders/contracts';
import type { EventType } from '@orders/contracts';
import { testPrisma } from '../db/truncate/index.ts';
import { checkViolation } from '../db/schema-helpers/index.ts';
import type { IssueSummary, LockGate, OutboxRowState, SeededProductRow } from '../types.ts';
import type { Product } from '../../modules/catalog/index.ts';
import { lockGateOf } from '../lock-gate/index.ts';
import { TEST_TX_TIMEOUT_MS } from '../timeouts/index.ts';

/** Fixed timestamps for seeded rows, so "updated_at unchanged" / "updated_at moved" is observable. */
export const SEEDED_AT = new Date('2026-01-15T10:00:00.000Z');

/** Inserts products with explicit ids and created_at = updated_at = SEEDED_AT. */
export async function seedProducts(products: readonly SeededProductRow[]): Promise<void> {
  await testPrisma.product.createMany({
    data: products.map((product) => ({ ...product, createdAt: SEEDED_AT, updatedAt: SEEDED_AT })),
  });
}

/** Every products row, ordered by id. */
export async function productRows(): Promise<Product[]> {
  return testPrisma.product.findMany({
    select: { id: true, name: true, priceMinor: true, createdAt: true, updatedAt: true },
    orderBy: { id: 'asc' },
  });
}

/** Every outbox_events row (without id/occurred_at), in insertion order. */
export async function outboxRows(): Promise<OutboxRowState[]> {
  return testPrisma.outboxEvent.findMany({
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: {
      type: true,
      version: true,
      payload: true,
      processedAt: true,
      attempts: true,
      lastError: true,
      requestId: true,
    },
  });
}

/**
 * The outbox row a freshly appended event must produce: EVENT_VERSION, unprocessed, no attempts, and the id of the
 * request that wrote it (null: written outside a request).
 */
export function pendingEvent(type: string, payload: unknown, requestId: string | null = null): OutboxRowState {
  return { type, version: EVENT_VERSION, payload, processedAt: null, attempts: 0, lastError: null, requestId };
}

/**
 * Creates a BEFORE `operation` row trigger on `table` that raises `message` (SQLSTATE P0001), runs `body`, and
 * always drops the trigger and its function afterwards. `table`/`operation` are test constants, never input.
 */
export async function withFailingTrigger(
  table: 'outbox_events' | 'refresh_tokens',
  operation: 'INSERT' | 'UPDATE',
  message: string,
  body: () => Promise<void>,
): Promise<void> {
  const name = `business_logic_test_fail_${table}_${operation.toLowerCase()}`;
  await testPrisma.$executeRawUnsafe(
    `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION '${message}' USING ERRCODE = 'P0001'; END $$`,
  );
  try {
    await testPrisma.$executeRawUnsafe(
      `CREATE TRIGGER ${name} BEFORE ${operation} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    );
    await body();
  } finally {
    await testPrisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
    await testPrisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
  }
}

/** A BEFORE INSERT trigger on outbox_events that raises `outbox unavailable`; see {@link withFailingTrigger}. */
export async function withFailingOutboxInsert(body: () => Promise<void>): Promise<void> {
  await withFailingTrigger('outbox_events', 'INSERT', 'outbox unavailable', body);
}

/** DbErrorInfo of the failing-trigger insert (observed with Prisma 7.10 + adapter-pg). */
export const OUTBOX_TRIGGER_FAILURE = {
  prismaCode: 'P2039',
  kind: 'postgres',
  pgCode: 'P0001',
  constraint: undefined,
  pgMessage: 'outbox unavailable',
} as const;

/** DbErrorInfo of a products_price_minor_check violation (observed with Prisma 7.10 + adapter-pg). */
export const PRICE_CHECK_VIOLATION = checkViolation('products', 'products_price_minor_check');

/** Zod issue code + path of a ZodError; anything else is a test failure. */
export function zodIssues(error: unknown): IssueSummary[] {
  if (!(error instanceof ZodError)) {
    throw new Error('Expected a ZodError', { cause: error });
  }
  return error.issues.map(({ code, path }) => ({ code, path }));
}

/** DbErrorInfo of an int4 overflow on products.price_minor (observed with Prisma 7.10 + adapter-pg). */
export const PRICE_INT4_OVERFLOW = {
  prismaCode: 'P2020',
  kind: 'ValueOutOfRange',
  pgCode: '22003',
  constraint: undefined,
  pgMessage: `value "${INT4_MAX + 1}" is out of range for type integer`,
} as const;

/** Advisory lock key the outbox-blocking trigger waits on (a test constant, unrelated to any business key). */
const OUTBOX_BLOCK_LOCK_KEY = 7_031_977;
const OUTBOX_BLOCK_NAME = 'business_logic_test_block_outbox_insert';

/**
 * While `body` runs, every INSERT of an outbox event of `type` waits inside a BEFORE INSERT trigger on an advisory
 * lock held by a gate transaction — so the writer's transaction stays open with all locks it already took. The
 * gate releases the lock once `body` resolves (`body` gets the gate for {@link waitForLockWaiters}); the trigger and
 * its function are always dropped afterwards.
 * Other event types are not affected.
 */
export async function withOutboxEventTypeBlocked<T>(type: EventType, body: (gate: LockGate) => Promise<T>): Promise<T> {
  await testPrisma.$executeRawUnsafe(
    `CREATE FUNCTION ${OUTBOX_BLOCK_NAME}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.type = '${type}' THEN PERFORM pg_advisory_xact_lock(${OUTBOX_BLOCK_LOCK_KEY}); END IF;
       RETURN NEW;
     END $$`,
  );
  try {
    await testPrisma.$executeRawUnsafe(
      `CREATE TRIGGER ${OUTBOX_BLOCK_NAME} BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION ${OUTBOX_BLOCK_NAME}()`,
    );
    return await testPrisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${OUTBOX_BLOCK_LOCK_KEY})`;
        return body(await lockGateOf(tx));
      },
      { timeout: TEST_TX_TIMEOUT_MS },
    );
  } finally {
    await testPrisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${OUTBOX_BLOCK_NAME} ON outbox_events`);
    await testPrisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${OUTBOX_BLOCK_NAME}()`);
  }
}
