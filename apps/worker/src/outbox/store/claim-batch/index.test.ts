import { beforeEach, describe, expect, it } from 'vitest';
import { TEST_RACE_MS, fixedUuid, testPrisma, truncateAll } from '@orders/core/testing';
import { claimBatch } from './index.ts';
import { markFailed, markProcessed } from '../mark-event/index.ts';
import type { ClaimLimits, OutboxRow } from '../../../types.ts';
import { insertRawEvent, makeRetriesDue, readOutbox, setNextAttemptIn } from '../../../testing/outbox-rows/index.ts';
import { EVENT_VERSION } from '@orders/contracts';
import { DEFAULT_BATCH_SIZE } from '../../../config/index.ts';
import { TEST_MAX_ATTEMPTS } from '../../../testing/build-test-worker/index.ts';

const T1 = new Date('2026-01-01T10:00:00.000Z');
const T2 = new Date('2026-01-01T10:00:01.000Z');
const T3 = new Date('2026-01-01T10:00:02.000Z');
const ID_1 = fixedUuid(1);
const ID_2 = fixedUuid(2);
const ID_3 = fixedUuid(3);
const ID_4 = fixedUuid(4);
const LIMITS = { batchSize: DEFAULT_BATCH_SIZE, maxAttempts: TEST_MAX_ATTEMPTS };

class RollbackSignal extends Error {}

/** How a transaction ended: committed, rolled back by a RollbackSignal, or failed with any other error. */
async function outcomeOf(transaction: Promise<unknown>): Promise<string> {
  try {
    await transaction;
    return 'committed';
  } catch (error) {
    return error instanceof RollbackSignal ? 'rolled back' : 'failed';
  }
}

function row(id: string, occurredAt: Date, n: number, attempts = 0): OutboxRow {
  return { id, type: 'order.created', version: EVENT_VERSION, payload: { n }, occurredAt, attempts, requestId: null };
}

async function seed(id: string, occurredAt: Date, n: number, attempts = 0): Promise<void> {
  await insertRawEvent({ id, type: 'order.created', payload: { n }, occurredAt, attempts });
}

async function claim(limits: ClaimLimits): Promise<OutboxRow[]> {
  return testPrisma.$transaction((tx) => claimBatch(tx, limits));
}

beforeEach(async () => {
  await truncateAll();
});

describe('claimBatch ordering', () => {
  it('returns an empty list for an empty outbox', async () => {
    // Act
    const rows = await claim(LIMITS);

    // Assert
    expect(rows).toEqual([]);
  });

  it('orders by (occurred_at, id) with id as tie-break and maps columns to camelCase with real types', async () => {
    // Arrange: insertion order deliberately differs from the expected order
    await seed(ID_3, T2, 3);
    await seed(ID_2, T1, 2);
    await seed(ID_1, T1, 1);
    await seed(ID_4, T3, 4);

    // Act
    const rows = await claim(LIMITS);

    // Assert
    expect(rows).toEqual([row(ID_1, T1, 1), row(ID_2, T1, 2), row(ID_3, T2, 3), row(ID_4, T3, 4)]);
    expect(rows[0]?.occurredAt).toBeInstanceOf(Date);
    expect(typeof rows[0]?.version).toBe('number');
    expect(typeof rows[0]?.attempts).toBe('number');
  });

  it('claims request_id as requestId: the stored id, or null for an event written outside a request', async () => {
    // Arrange
    await insertRawEvent({
      id: ID_1,
      type: 'order.created',
      payload: { n: 1 },
      occurredAt: T1,
      requestId: 'req-claimed',
    });
    await seed(ID_2, T2, 2);

    // Act
    const rows = await claim(LIMITS);

    // Assert
    expect(rows).toEqual([{ ...row(ID_1, T1, 1), requestId: 'req-claimed' }, row(ID_2, T2, 2)]);
  });
});

describe('claimBatch filters', () => {
  it('skips processed events and events at maxAttempts, keeps maxAttempts - 1', async () => {
    // Arrange
    await seed(ID_1, T1, 1, 4); // maxAttempts - 1: claimed
    await seed(ID_2, T1, 2, 5); // == maxAttempts: skipped
    await seed(ID_3, T2, 3, 0);
    await testPrisma.outboxEvent.update({ where: { id: ID_3 }, data: { processedAt: T3 } }); // processed: skipped
    await seed(ID_4, T3, 4, 0);

    // Act
    const rows = await claim({ batchSize: DEFAULT_BATCH_SIZE, maxAttempts: TEST_MAX_ATTEMPTS });

    // Assert
    expect(rows).toEqual([row(ID_1, T1, 1, 4), row(ID_4, T3, 4, 0)]);
  });

  it('honours the maxAttempts parameter (attempts 2 passes for 3, fails for 2)', async () => {
    // Arrange
    await seed(ID_1, T1, 1, 2);

    // Act
    const under = await claim({ batchSize: DEFAULT_BATCH_SIZE, maxAttempts: 3 });
    const at = await claim({ batchSize: DEFAULT_BATCH_SIZE, maxAttempts: 2 });

    // Assert
    expect(under).toEqual([row(ID_1, T1, 1, 2)]);
    expect(at).toEqual([]);
  });

  it.each([
    { batchSize: 1, expected: [ID_1] },
    { batchSize: 2, expected: [ID_1, ID_2] },
    { batchSize: 4, expected: [ID_1, ID_2, ID_3, ID_4] },
    { batchSize: 5, expected: [ID_1, ID_2, ID_3, ID_4] },
  ])('batchSize $batchSize of 4 returns the first $expected.length in order', async ({ batchSize, expected }) => {
    // Arrange
    await seed(ID_1, T1, 1);
    await seed(ID_2, T1, 2);
    await seed(ID_3, T2, 3);
    await seed(ID_4, T3, 4);

    // Act
    const rows = await claim({ batchSize, maxAttempts: TEST_MAX_ATTEMPTS });

    // Assert
    expect(rows.map((r) => r.id)).toEqual(expected);
  });
});

describe('claimBatch retry pause (next_attempt_at)', () => {
  it('skips an event whose next_attempt_at is still ahead and claims one whose next_attempt_at has passed', async () => {
    // Arrange
    await seed(ID_1, T1, 1, 1);
    await setNextAttemptIn(ID_1, 60);
    await seed(ID_2, T2, 2, 1);
    await setNextAttemptIn(ID_2, -0.001);

    // Act
    const rows = await claim(LIMITS);

    // Assert
    expect(rows).toEqual([row(ID_2, T2, 2, 1)]);
  });

  it('still orders due events by (occurred_at, id), not by next_attempt_at', async () => {
    // Arrange: the older event became due later
    await seed(ID_1, T1, 1, 1);
    await setNextAttemptIn(ID_1, -1);
    await seed(ID_2, T2, 2, 1);
    await setNextAttemptIn(ID_2, -60);

    // Act
    const rows = await claim(LIMITS);

    // Assert
    expect(rows).toEqual([row(ID_1, T1, 1, 1), row(ID_2, T2, 2, 1)]);
  });

  it('a just-failed event is not claimed again until its pause ends', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    await testPrisma.$transaction((tx) => markFailed(tx, ID_1, 'Error: boom'));

    // Act
    const whilePaused = await claim(LIMITS);
    await makeRetriesDue();
    const afterPause = await claim(LIMITS);

    // Assert
    expect(whilePaused).toEqual([]);
    expect(afterPause).toEqual([row(ID_1, T1, 1, 1)]);
  });

  it('a new event is claimable at once: next_attempt_at defaults to the insert time', async () => {
    // Arrange
    await seed(ID_1, T1, 1);

    // Act
    const rows = await claim(LIMITS);

    // Assert
    expect(rows).toEqual([row(ID_1, T1, 1)]);
  });
});

describe('claimBatch row locking (SKIP LOCKED)', () => {
  it('a concurrent claim gets the other rows without waiting; after rollback the first rows are claimable again', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    await seed(ID_2, T1, 2);
    await seed(ID_3, T2, 3);
    await seed(ID_4, T3, 4);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markClaimed: (rows: OutboxRow[]) => void = () => undefined;
    const claimedByA = new Promise<OutboxRow[]>((resolve) => {
      markClaimed = resolve;
    });
    const txA = testPrisma.$transaction(async (tx) => {
      markClaimed(await claimBatch(tx, { batchSize: 2, maxAttempts: TEST_MAX_ATTEMPTS }));
      await gate;
      throw new RollbackSignal('rollback A');
    });
    const outcomeA = outcomeOf(txA);

    // Act: B runs while A is still open and holds its rows
    const rowsA = await claimedByA;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'blocked'>((resolve) => {
      timer = setTimeout(() => resolve('blocked'), TEST_RACE_MS);
    });
    const rowsB = await Promise.race([
      claim({ batchSize: DEFAULT_BATCH_SIZE, maxAttempts: TEST_MAX_ATTEMPTS }),
      timeout,
    ]).finally(() => {
      clearTimeout(timer);
    });
    release();
    const resultA = await outcomeA;
    const rowsC = await claim({ batchSize: 2, maxAttempts: TEST_MAX_ATTEMPTS });

    // Assert
    expect(rowsA).toEqual([row(ID_1, T1, 1), row(ID_2, T1, 2)]);
    expect(rowsB).toEqual([row(ID_3, T2, 3), row(ID_4, T3, 4)]);
    expect(resultA).toBe('rolled back');
    expect(rowsC).toEqual([row(ID_1, T1, 1), row(ID_2, T1, 2)]);
  });
});

describe('markProcessed', () => {
  it('sets processed_at on the row only, keeps other columns and other rows', async () => {
    // Arrange
    await seed(ID_1, T1, 1, 2);
    await seed(ID_2, T2, 2);
    const before = await readOutbox();
    const startedAt = Date.now();

    // Act
    await testPrisma.$transaction((tx) => markProcessed(tx, ID_1));

    // Assert
    const after = await readOutbox();
    const processedAt = after[0]?.processedAt;
    expect(processedAt).toBeInstanceOf(Date);
    expect(processedAt?.getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
    expect(after).toEqual([{ ...before[0], processedAt }, before[1]]);
    expect(after[1]?.processedAt).toBeNull();
  });

  it('does not change processed_at on a repeated call', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    await testPrisma.$transaction((tx) => markProcessed(tx, ID_1));
    const first = await readOutbox();

    // Act
    await testPrisma.$transaction((tx) => markProcessed(tx, ID_1));

    // Assert
    expect(await readOutbox()).toEqual(first);
  });

  it('is a no-op for an unknown id', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    const before = await readOutbox();

    // Act
    await testPrisma.$transaction((tx) => markProcessed(tx, ID_2));

    // Assert
    expect(await readOutbox()).toEqual(before);
  });
});

describe('markFailed', () => {
  it('increments attempts, records last_error, keeps processed_at null and returns the new attempts', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    await seed(ID_2, T2, 2);

    // Act
    const first = await testPrisma.$transaction((tx) => markFailed(tx, ID_1, 'Error: boom'));
    const afterFirst = await readOutbox();
    const second = await testPrisma.$transaction((tx) => markFailed(tx, ID_1, 'TypeError: again'));
    const afterSecond = await readOutbox();

    // Assert
    expect(first).toBe(1);
    expect(afterFirst[0]).toMatchObject({ id: ID_1, attempts: 1, lastError: 'Error: boom', processedAt: null });
    expect(second).toBe(2);
    expect(afterSecond).toEqual([
      {
        id: ID_1,
        type: 'order.created',
        version: EVENT_VERSION,
        payload: { n: 1 },
        occurredAt: T1,
        processedAt: null,
        attempts: 2,
        lastError: 'TypeError: again',
        requestId: null,
      },
      {
        id: ID_2,
        type: 'order.created',
        version: EVENT_VERSION,
        payload: { n: 2 },
        occurredAt: T2,
        processedAt: null,
        attempts: 0,
        lastError: null,
        requestId: null,
      },
    ]);
  });

  it('passes the error text as a parameter, not as SQL', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    const hostile = "x'; DELETE FROM outbox_events; --";

    // Act
    await testPrisma.$transaction((tx) => markFailed(tx, ID_1, hostile));

    // Assert
    const rows = await readOutbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lastError).toBe(hostile);
  });

  it('rejects for an unknown id with the exact message and changes nothing', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    const before = await readOutbox();

    // Act
    const error = await testPrisma
      .$transaction((tx) => markFailed(tx, ID_2, 'Error: boom'))
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );

    // Assert
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : '').toBe(`outbox event ${ID_2} not found`);
    expect(await readOutbox()).toEqual(before);
  });

  it('rolls back with its transaction', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    const before = await readOutbox();

    // Act
    const outcome = await outcomeOf(
      testPrisma.$transaction(async (tx) => {
        await markFailed(tx, ID_1, 'Error: boom');
        throw new RollbackSignal('abort');
      }),
    );

    // Assert
    expect(outcome).toBe('rolled back');
    const after = await readOutbox();
    expect(after).toEqual(before);
    expect(after[0]).toMatchObject({ attempts: 0, lastError: null });
  });
});
