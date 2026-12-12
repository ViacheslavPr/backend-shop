import { beforeEach, describe, expect, it } from 'vitest';
import { SECONDS_PER_HOUR, TEST_RACE_MS, testPrisma, truncateAll } from '@orders/core/testing';
import { CLEANUP_BATCH_SIZE, deleteProcessedBatch } from './index.ts';
import { MAX_OUTBOX_RETENTION_HOURS } from '../../../config/index.ts';
import { countOutbox, insertProcessedEvents, insertRawEvent, readOutbox, setProcessedAgo } from '../../../testing/outbox-rows/index.ts';
import { EXPIRED_AGE_SECONDS, KEPT_AGE_SECONDS, TEST_RETENTION_HOURS } from '../../../testing/retention/index.ts';

// As old as the longest retention the config allows: no setting would keep a processed row this old.
const MAX_RETENTION_SECONDS = MAX_OUTBOX_RETENTION_HOURS * SECONDS_PER_HOUR;

const T1 = new Date('2025-01-01T10:00:00.000Z');

function eventId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

async function seed(n: number, attempts = 0): Promise<string> {
  const row = await insertRawEvent({ id: eventId(n), type: 'order.created', payload: { n }, occurredAt: T1, attempts });
  return row.id;
}

beforeEach(async () => {
  await truncateAll();
});

describe('CLEANUP_BATCH_SIZE', () => {
  it('is 1000 rows per DELETE', () => {
    expect(CLEANUP_BATCH_SIZE).toBe(1000);
  });
});

describe('deleteProcessedBatch retention', () => {
  it('deletes events processed before the retention window and keeps the ones processed inside it', async () => {
    // Arrange
    const expired = await seed(1);
    await setProcessedAgo(expired, EXPIRED_AGE_SECONDS);
    const recent = await seed(2);
    await setProcessedAgo(recent, KEPT_AGE_SECONDS);

    // Act
    const deleted = await deleteProcessedBatch(testPrisma, TEST_RETENTION_HOURS);

    // Assert
    expect(deleted).toBe(1);
    expect((await readOutbox()).map((row) => row.id)).toEqual([recent]);
  });

  it('honours the retention parameter: 2 hours keeps an event processed 61 minutes ago', async () => {
    // Arrange
    const id = await seed(1);
    await setProcessedAgo(id, EXPIRED_AGE_SECONDS);

    // Act
    const deleted = await deleteProcessedBatch(testPrisma, 2);

    // Assert
    expect(deleted).toBe(0);
    expect((await readOutbox()).map((row) => row.id)).toEqual([id]);
  });

  it('never deletes an unprocessed event, pending or dead, however old', async () => {
    // Arrange
    const pending = await seed(1);
    const dead = await seed(2, 100);
    await testPrisma.$executeRaw`
      UPDATE outbox_events SET occurred_at = clock_timestamp() - make_interval(secs => ${MAX_RETENTION_SECONDS}::float8), last_error = 'Error: boom'
      WHERE id = ${dead}::uuid`;
    const before = await readOutbox();

    // Act
    const deleted = await deleteProcessedBatch(testPrisma, TEST_RETENTION_HOURS);

    // Assert
    expect(deleted).toBe(0);
    expect(await readOutbox()).toEqual(before);
    expect(before.map((row) => [row.id, row.processedAt, row.attempts])).toEqual([
      [pending, null, 0],
      [dead, null, 100],
    ]);
  });

  it('returns 0 and changes nothing on an empty outbox', async () => {
    // Act
    const deleted = await deleteProcessedBatch(testPrisma, TEST_RETENTION_HOURS);

    // Assert
    expect(deleted).toBe(0);
    expect(await countOutbox()).toBe(0);
  });
});

describe('deleteProcessedBatch batch size', () => {
  it.each([
    { expired: CLEANUP_BATCH_SIZE - 1, deleted: CLEANUP_BATCH_SIZE - 1 },
    { expired: CLEANUP_BATCH_SIZE, deleted: CLEANUP_BATCH_SIZE },
    { expired: CLEANUP_BATCH_SIZE + 1, deleted: CLEANUP_BATCH_SIZE },
  ])('of $expired expired events one call deletes $deleted', async ({ expired, deleted }) => {
    // Arrange
    await insertProcessedEvents(expired, EXPIRED_AGE_SECONDS);

    // Act
    const result = await deleteProcessedBatch(testPrisma, TEST_RETENTION_HOURS);

    // Assert
    expect(result).toBe(deleted);
    expect(await countOutbox()).toBe(expired - deleted);
  });
});

describe('deleteProcessedBatch row locking (SKIP LOCKED)', () => {
  it('skips an expired row locked by another transaction without waiting and deletes the rest', async () => {
    // Arrange
    const locked = await seed(1);
    await setProcessedAgo(locked, EXPIRED_AGE_SECONDS);
    const free = await seed(2);
    await setProcessedAgo(free, EXPIRED_AGE_SECONDS);
    let deleted: number | 'blocked' | undefined;

    // Act: the row stays locked while the DELETE runs
    await testPrisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM outbox_events WHERE id = ${locked}::uuid FOR UPDATE`;
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<'blocked'>((resolve) => {
        timer = setTimeout(() => resolve('blocked'), TEST_RACE_MS);
      });
      deleted = await Promise.race([deleteProcessedBatch(testPrisma, TEST_RETENTION_HOURS), timeout]).finally(() => {
        clearTimeout(timer);
      });
    });

    // Assert
    expect(deleted).toBe(1);
    expect((await readOutbox()).map((row) => row.id)).toEqual([locked]);
  });
});
