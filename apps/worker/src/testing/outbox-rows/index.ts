import type { Prisma } from '@orders/core';
import { testPrisma } from '@orders/core/testing';

export interface OutboxRowSnapshot {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly payload: Prisma.JsonValue;
  readonly occurredAt: Date;
  readonly processedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
}

export interface RawEventInput {
  readonly id?: string;
  readonly type: string;
  readonly version?: number;
  readonly payload: Prisma.InputJsonValue;
  readonly occurredAt?: Date;
  readonly attempts?: number;
}

// next_attempt_at is left out: it is set from the database clock, so tests read it with readNextAttemptAt and
// compare it with that clock instead of with a stored snapshot.
const SNAPSHOT_COLUMNS = {
  id: true,
  type: true,
  version: true,
  payload: true,
  occurredAt: true,
  processedAt: true,
  attempts: true,
  lastError: true,
} as const;

// The 8 data columns of every outbox row, ordered like the worker claims them: (occurred_at, id).
export async function readOutbox(): Promise<OutboxRowSnapshot[]> {
  return testPrisma.outboxEvent.findMany({ select: SNAPSHOT_COLUMNS, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
}

// Inserts a hand-made event (possibly malformed) directly into outbox_events.
export async function insertRawEvent(input: RawEventInput): Promise<OutboxRowSnapshot> {
  return testPrisma.outboxEvent.create({
    select: SNAPSHOT_COLUMNS,
    data: {
      ...(input.id === undefined ? {} : { id: input.id }),
      type: input.type,
      ...(input.version === undefined ? {} : { version: input.version }),
      payload: input.payload,
      ...(input.occurredAt === undefined ? {} : { occurredAt: input.occurredAt }),
      ...(input.attempts === undefined ? {} : { attempts: input.attempts }),
    },
  });
}

/** The database clock (clock_timestamp()), the clock next_attempt_at and processed_at are written with. */
export async function databaseNow(): Promise<Date> {
  const rows = await testPrisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  const [row] = rows;
  if (row === undefined) throw new Error('clock_timestamp() returned no row');
  return row.now;
}

export async function readNextAttemptAt(id: string): Promise<Date> {
  const rows = await testPrisma.$queryRaw<{ nextAttemptAt: Date }[]>`
    SELECT next_attempt_at AS "nextAttemptAt" FROM outbox_events WHERE id = ${id}::uuid`;
  const [row] = rows;
  if (row === undefined) throw new Error(`outbox event ${id} not found`);
  return row.nextAttemptAt;
}

/** Moves next_attempt_at of one event to `seconds` from the database clock (negative: into the past). */
export async function setNextAttemptIn(id: string, seconds: number): Promise<void> {
  await testPrisma.$executeRaw`
    UPDATE outbox_events SET next_attempt_at = clock_timestamp() + make_interval(secs => ${seconds}::float8)
    WHERE id = ${id}::uuid`;
}

/** Ends the retry pause of every unprocessed event, so a test can re-claim a failed one without waiting it out. */
export async function makeRetriesDue(): Promise<void> {
  await testPrisma.$executeRaw`
    UPDATE outbox_events SET next_attempt_at = clock_timestamp() WHERE processed_at IS NULL`;
}

/** Marks one event processed `seconds` ago by the database clock. */
export async function setProcessedAgo(id: string, seconds: number): Promise<void> {
  await testPrisma.$executeRaw`
    UPDATE outbox_events SET processed_at = clock_timestamp() - make_interval(secs => ${seconds}::float8)
    WHERE id = ${id}::uuid`;
}

/** Inserts `count` order.created events processed `seconds` ago by the database clock. */
export async function insertProcessedEvents(count: number, seconds: number): Promise<void> {
  await testPrisma.$executeRaw`
    INSERT INTO outbox_events (type, payload, processed_at)
    SELECT 'order.created', jsonb_build_object('orderId', n), clock_timestamp() - make_interval(secs => ${seconds}::float8)
    FROM generate_series(1, ${count}::int) AS n`;
}

export async function countOutbox(): Promise<number> {
  return testPrisma.outboxEvent.count();
}
