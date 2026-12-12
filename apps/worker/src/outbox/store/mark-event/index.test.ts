import { beforeEach, describe, expect, it } from 'vitest';
import { MS_PER_SECOND } from '@orders/core';
import { testPrisma, truncateAll } from '@orders/core/testing';
import { MAX_RETRY_DELAY_SECONDS, RETRY_BASE_DELAY_SECONDS, markFailed, markProcessed } from './index.ts';
import { databaseNow, insertRawEvent, readNextAttemptAt, readOutbox, setNextAttemptIn } from '../../../testing/outbox-rows/index.ts';

const ID_1 = '00000000-0000-4000-8000-000000000001';
const ID_2 = '00000000-0000-4000-8000-000000000002';
const T1 = new Date('2026-01-01T10:00:00.000Z');
const T2 = new Date('2026-01-01T10:00:01.000Z');

class RollbackSignal extends Error {}

interface FailureTiming {
  readonly attempts: number;
  readonly before: Date;
  readonly after: Date;
  readonly nextAttemptAt: Date;
}

async function seed(id: string, occurredAt: Date, attempts = 0): Promise<void> {
  await insertRawEvent({ id, type: 'order.created', payload: { id }, occurredAt, attempts });
}

// markFailed between two readings of the database clock: next_attempt_at - delay must fall between them.
async function failTimed(id: string): Promise<FailureTiming> {
  const before = await databaseNow();
  const attempts = await testPrisma.$transaction((tx) => markFailed(tx, id, 'Error: boom'));
  const after = await databaseNow();
  return { attempts, before, after, nextAttemptAt: await readNextAttemptAt(id) };
}

beforeEach(async () => {
  await truncateAll();
});

describe('retry delay constants', () => {
  it('start at 2 s and stop growing at 10 minutes', () => {
    expect(RETRY_BASE_DELAY_SECONDS).toBe(2);
    expect(MAX_RETRY_DELAY_SECONDS).toBe(600);
  });
});

describe('markFailed retry delay (2 s doubling per attempt, capped at 600 s)', () => {
  it.each([
    { attemptsBefore: 0, attempts: 1, delaySeconds: 2 },
    { attemptsBefore: 1, attempts: 2, delaySeconds: 4 },
    { attemptsBefore: 8, attempts: 9, delaySeconds: 512 },
    { attemptsBefore: 9, attempts: 10, delaySeconds: 600 },
    // 2 * 2^99 s is far past the largest interval: the cap must apply before the interval is built.
    { attemptsBefore: 99, attempts: 100, delaySeconds: 600 },
    // Far past MAX_ATTEMPTS (a row edited by hand): 2^2000 alone overflows float8, so the exponent itself must be capped.
    { attemptsBefore: 2000, attempts: 2001, delaySeconds: 600 },
  ])(
    'failure number $attempts sets next_attempt_at to the database clock + $delaySeconds s',
    async ({ attemptsBefore, attempts, delaySeconds }) => {
      // Arrange
      await seed(ID_1, T1, attemptsBefore);

      // Act
      const timing = await failTimed(ID_1);

      // Assert
      expect(timing.attempts).toBe(attempts);
      const delayStart = timing.nextAttemptAt.getTime() - delaySeconds * MS_PER_SECOND;
      expect(delayStart).toBeGreaterThanOrEqual(timing.before.getTime());
      expect(delayStart).toBeLessThanOrEqual(timing.after.getTime());
    },
  );

  it('changes next_attempt_at of the failed row only', async () => {
    // Arrange
    await seed(ID_1, T1);
    await seed(ID_2, T2);
    await setNextAttemptIn(ID_2, -60);
    const otherBefore = await readNextAttemptAt(ID_2);

    // Act
    await failTimed(ID_1);

    // Assert
    expect(await readNextAttemptAt(ID_2)).toEqual(otherBefore);
  });

  it('rolls next_attempt_at back with its transaction', async () => {
    // Arrange
    await seed(ID_1, T1);
    const before = await readNextAttemptAt(ID_1);

    // Act
    const outcome = await testPrisma
      .$transaction(async (tx) => {
        await markFailed(tx, ID_1, 'Error: boom');
        throw new RollbackSignal('abort');
      })
      .then(
        () => 'committed',
        (error: unknown) => (error instanceof RollbackSignal ? 'rolled back' : 'failed'),
      );

    // Assert
    expect(outcome).toBe('rolled back');
    expect(await readNextAttemptAt(ID_1)).toEqual(before);
    expect(await readOutbox()).toEqual([expect.objectContaining({ id: ID_1, attempts: 0, lastError: null })]);
  });
});

describe('markProcessed and next_attempt_at', () => {
  it('leaves next_attempt_at as it was', async () => {
    // Arrange
    await seed(ID_1, T1, 1);
    await setNextAttemptIn(ID_1, -30);
    const before = await readNextAttemptAt(ID_1);

    // Act
    await testPrisma.$transaction((tx) => markProcessed(tx, ID_1));

    // Assert
    expect(await readNextAttemptAt(ID_1)).toEqual(before);
  });
});
