import type { Prisma } from '@orders/database';
import { testPrisma } from '@orders/database/testing';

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

// All outbox rows (all 8 columns) ordered like the worker claims them: (occurred_at, id).
export async function readOutbox(): Promise<OutboxRowSnapshot[]> {
  return testPrisma.outboxEvent.findMany({ orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
}

// Inserts a hand-made event (possibly malformed) directly into outbox_events.
export async function insertRawEvent(input: RawEventInput): Promise<OutboxRowSnapshot> {
  return testPrisma.outboxEvent.create({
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
