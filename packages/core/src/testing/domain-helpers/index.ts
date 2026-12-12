import { ZodError } from 'zod';
import { EVENT_VERSION, INT4_MAX } from '@orders/contracts';
import { setTimeout as sleep } from 'node:timers/promises';
import { testPrisma } from '../db/truncate/index.ts';
import type { Tx } from '../../index.ts';
import type { GateEnding, GateOrder, LockGate, OutboxRow, ProductRow } from '../types.ts';
import { GateRollback } from '../gate-rollback/index.ts';
import { lockGateOf, waitForLockWaiters } from '../lock-gate/index.ts';
import { TEST_TX_TIMEOUT_MS } from '../timeouts/index.ts';
import type { NewUser } from '../../modules/auth/types.ts';

/** RFC 4122 UUID (any version), as produced by gen_random_uuid(). */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Fixed timestamps for seeded rows, so "updated_at unchanged" / "updated_at moved" is observable. */
export const SEEDED_AT = new Date('2026-01-15T10:00:00.000Z');

/** Inserts products with explicit ids and created_at = updated_at = SEEDED_AT. */
export async function seedProducts(
  products: readonly { readonly id: number; readonly name: string; readonly priceMinor: number }[],
): Promise<void> {
  await testPrisma.product.createMany({
    data: products.map((product) => ({ ...product, createdAt: SEEDED_AT, updatedAt: SEEDED_AT })),
  });
}

/** Every products row, ordered by id. */
export async function productRows(): Promise<ProductRow[]> {
  return testPrisma.product.findMany({ orderBy: { id: 'asc' } });
}

/** Every outbox_events row (without id/occurred_at), in insertion order. */
export async function outboxRows(): Promise<OutboxRow[]> {
  return testPrisma.outboxEvent.findMany({
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: { type: true, version: true, payload: true, processedAt: true, attempts: true, lastError: true },
  });
}

/** The outbox row a freshly appended event must produce: EVENT_VERSION, unprocessed, no attempts. */
export function pendingEvent(type: string, payload: unknown): OutboxRow {
  return { type, version: EVENT_VERSION, payload, processedAt: null, attempts: 0, lastError: null };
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
export const PRICE_CHECK_VIOLATION = {
  prismaCode: 'P2039',
  kind: 'postgres',
  pgCode: '23514',
  constraint: undefined,
  pgMessage: 'new row for relation "products" violates check constraint "products_price_minor_check"',
} as const;

/** Zod issue code + path of a ZodError; anything else is a test failure. */
export function zodIssues(error: unknown): { readonly code: string; readonly path: readonly PropertyKey[] }[] {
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

/** A promise plus its resolver (Promise.withResolvers is not in the ES2023 lib of tsconfig.base). */
function deferred<T = void>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const GATE_ENDINGS: Readonly<Record<GateEnding, () => void>> = {
  commit: () => undefined,
  rollback: () => {
    throw new GateRollback('gate rolled back on purpose');
  },
};

function endGate(ending: GateEnding): void {
  GATE_ENDINGS[ending]();
}

/** Awaits the gate transaction; its own deliberate rollback is the expected outcome, anything else propagates. */
async function finishGate(gateTx: Promise<unknown>): Promise<void> {
  try {
    await gateTx;
  } catch (error: unknown) {
    if (!(error instanceof GateRollback)) {
      throw error;
    }
  }
}

/**
 * Runs `contenders` while a separate transaction (the gate) holds the locks taken by `lock`: the gate commits
 * only after `waiters` backends are blocked behind it, so every contender has started its work (and, without a
 * lock of its own, already read the rows) before any of them can write. Settlements are attached before the gate
 * opens, so an early rejection is never unhandled.
 */
async function settleBehindGate<T>(
  lock: (tx: Tx) => Promise<unknown>,
  waiters: number,
  contenders: (gate: LockGate) => readonly Promise<T>[],
  ending: GateEnding = 'commit',
): Promise<PromiseSettledResult<T>[]> {
  const gate = deferred();
  const locked = deferred<LockGate>();
  const gateTx = finishGate(
    testPrisma.$transaction(
      async (tx) => {
        await lock(tx);
        locked.resolve(await lockGateOf(tx));
        await gate.promise;
        endGate(ending);
      },
      { timeout: TEST_TX_TIMEOUT_MS },
    ),
  );
  const lockGate = await locked.promise;
  let settled: Promise<PromiseSettledResult<T>[]> = Promise.resolve([]);
  try {
    // Inside try: a contender that throws synchronously must still open the gate.
    const started = contenders(lockGate);
    settled = Promise.allSettled(started);
    await waitForLockWaiters(lockGate, waiters, started);
  } finally {
    gate.resolve();
    await gateTx;
  }
  return settled;
}

/** The fulfilled values of `results`, in order; any rejection fails the test with its reason. */
function fulfilledValues<T>(results: readonly PromiseSettledResult<T>[]): T[] {
  return results.map((result) => {
    if (result.status === 'rejected') {
      throw new Error('A raced contender was rejected', { cause: result.reason });
    }
    return result.value;
  });
}

/** {@link settleBehindGate} with the gate holding `SELECT ... FOR UPDATE` on products row `productId`. */
export async function raceBehindRowLock<T>(
  productId: number,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<T[]> {
  const results = await settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`,
    waiters,
    contenders,
  );
  return fulfilledValues(results);
}

/** {@link settleBehindGate} with the gate holding `SELECT ... FOR UPDATE` on refresh_tokens row `tokenId`. */
export async function raceBehindRefreshTokenLock<T>(
  tokenId: string,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${tokenId}::uuid FOR UPDATE`,
    waiters,
    contenders,
  );
}

/**
 * {@link settleBehindGate} with the gate holding an uncommitted INSERT of a users row with `email`: a contender's
 * existence check sees no such user, its own INSERT waits on the unique index and fails once the gate commits.
 */
export async function raceBehindUncommittedUser<T>(
  user: NewUser,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(async (tx) => tx.user.create({ data: user }), waiters, contenders);
}

/** The rejection reason of a settled contender; a fulfilled (or missing) result fails the test. */
export function rejectionReason<T>(result: PromiseSettledResult<T> | undefined): unknown {
  if (result?.status !== 'rejected') {
    throw new Error(`Expected a rejected contender, got ${result?.status ?? 'nothing'}`);
  }
  return result.reason;
}

/** The fulfilled values among settled contenders, in order. */
export function fulfilled<T>(results: readonly PromiseSettledResult<T>[]): T[] {
  return results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
}

/** The rejection reasons among settled contenders, in order. */
export function rejections<T>(results: readonly PromiseSettledResult<T>[]): unknown[] {
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
}

/**
 * Like {@link raceBehindRefreshTokenLock}, but starts the contenders one at a time: contender i is started only
 * once i earlier contenders are blocked, so they queue for the lock — and acquire it after the gate — in the
 * given order (PostgreSQL grants a contended row lock to waiters first come, first served).
 */
export async function queueBehindRefreshTokenLock<T>(
  tokenId: string,
  contenders: readonly (() => Promise<T>)[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${tokenId}::uuid FOR UPDATE`,
    contenders.length,
    (gate) => startInQueue(gate, contenders),
  );
}

/**
 * Starts `contenders` in order, each after all earlier ones are blocked behind `gate`; returns them all at once.
 * Every "blocked" wait is awaited by the next contender (the caller waits for the last one), so none floats.
 */
function startInQueue<T>(gate: LockGate, contenders: readonly (() => Promise<T>)[]): readonly Promise<T>[] {
  const queue: Promise<T>[] = [];
  contenders.forEach((start) => {
    const ahead = [...queue];
    queue.push(startBehind(gate, ahead, start));
  });
  return queue;
}

/** Starts `start` once every contender in `ahead` is blocked behind `gate`. */
async function startBehind<T>(gate: LockGate, ahead: readonly Promise<T>[], start: () => Promise<T>): Promise<T> {
  for (let blocked = 1; blocked <= ahead.length; blocked += 1) {
    await waitForLockWaiters(gate, blocked, ahead);
  }
  return start();
}

/**
 * {@link settleBehindGate} with the gate holding an uncommitted INSERT of an orders row with the contenders'
 * (user_id, idempotency_key): every contender's existence check sees no order and its own INSERT waits on the
 * unique index. `ending` = 'rollback' → the row vanishes and the contenders race among themselves (one wins, the
 * rest hit the unique violation behind the winner); 'commit' → the gate's row wins and every contender loses.
 */
export async function raceBehindUncommittedOrder<T>(
  order: GateOrder,
  ending: GateEnding,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(async (tx) => tx.order.create({ data: order }), waiters, contenders, ending);
}

/**
 * {@link settleBehindGate} with the gate holding `SELECT ... FOR UPDATE` on orders row `orderId`: a plain read
 * of the order is not blocked, so every contender has read the current status before any of them can write it.
 */
export async function raceBehindOrderLock<T>(
  orderId: number,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`,
    waiters,
    contenders,
  );
}

/**
 * Runs `whileLocked` inside a transaction holding `SELECT ... FOR UPDATE` on orders row `orderId`; the lock is
 * released (commit, nothing written) once `whileLocked` resolves. Lets a test act while a writer is blocked;
 * `whileLocked` gets the gate to wait for that writer with {@link waitForLockWaiters}.
 */
export async function withOrderRowLocked<T>(orderId: number, whileLocked: (gate: LockGate) => Promise<T>): Promise<T> {
  return testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      return whileLocked(await lockGateOf(tx));
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
}

/**
 * A gate transaction holds `SELECT ... FOR UPDATE` on orders row `orderId`; `contender` starts, and once it is
 * blocked on that row (so it has already read the order), the gate DELETEs the order — its items and history
 * cascade — and commits. The contender then finds the row gone. Returns the contender's settlement.
 */
export async function raceBehindOrderDeletion<T>(
  orderId: number,
  contender: () => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  let settled: Promise<PromiseSettledResult<T>[]> = Promise.resolve([]);
  await testPrisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      const gate = await lockGateOf(tx);
      const started = [contender()];
      settled = Promise.allSettled(started);
      await waitForLockWaiters(gate, 1, started);
      await tx.$executeRaw`DELETE FROM orders WHERE id = ${orderId}`;
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
  return settled;
}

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
export async function withOutboxEventTypeBlocked<T>(
  type: 'order.created' | 'order.status_changed' | 'product.price_changed',
  body: (gate: LockGate) => Promise<T>,
): Promise<T> {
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

async function settledMarker<T>(promise: Promise<T>): Promise<'settled'> {
  await Promise.allSettled([promise]);
  return 'settled';
}

/** 'settled' if `promise` settles within `ms`, else 'still pending' (the promise itself is left to the caller). */
export async function settlesWithin<T>(promise: Promise<T>, ms: number): Promise<'settled' | 'still pending'> {
  return Promise.race([settledMarker(promise), sleep(ms, 'still pending' as const, { ref: false })]);
}
