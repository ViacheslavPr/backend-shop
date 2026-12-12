import { beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, truncateAll } from '@orders/core/testing';
import { cleanUpOutbox } from './index.ts';
import { CLEANUP_BATCH_SIZE } from '../../store/delete-processed/index.ts';
import { countOutbox, insertProcessedEvents, insertRawEvent, readOutbox } from '../../../testing/outbox-rows/index.ts';
import { EXPIRED_AGE_SECONDS, KEPT_AGE_SECONDS, TEST_RETENTION_HOURS } from '../../../testing/retention/index.ts';

beforeEach(async () => {
  await truncateAll();
});

describe('cleanUpOutbox', () => {
  it.each([
    { expired: 0, batches: 'none' },
    { expired: CLEANUP_BATCH_SIZE, batches: 'one full batch, then an empty one' },
    { expired: 2 * CLEANUP_BATCH_SIZE + 1, batches: 'two full batches and one short' },
  ])('deletes all $expired expired events in one call ($batches) and returns the total', async ({ expired }) => {
    // Arrange
    await insertProcessedEvents(expired, EXPIRED_AGE_SECONDS);
    await insertProcessedEvents(3, KEPT_AGE_SECONDS);

    // Act
    const deleted = await cleanUpOutbox(testPrisma, TEST_RETENTION_HOURS, new AbortController().signal);

    // Assert
    expect(deleted).toBe(expired);
    expect(await countOutbox()).toBe(3);
  });

  it('leaves unprocessed events alone while deleting expired processed ones', async () => {
    // Arrange
    await insertProcessedEvents(2, EXPIRED_AGE_SECONDS);
    const pending = await insertRawEvent({ type: 'order.created', payload: {}, attempts: 100 });

    // Act
    const deleted = await cleanUpOutbox(testPrisma, TEST_RETENTION_HOURS, new AbortController().signal);

    // Assert
    expect(deleted).toBe(2);
    expect(await readOutbox()).toEqual([pending]);
  });

  it('with an already aborted signal deletes nothing', async () => {
    // Arrange
    await insertProcessedEvents(2, EXPIRED_AGE_SECONDS);
    const controller = new AbortController();
    controller.abort();

    // Act
    const deleted = await cleanUpOutbox(testPrisma, TEST_RETENTION_HOURS, controller.signal);

    // Assert
    expect(deleted).toBe(0);
    expect(await countOutbox()).toBe(2);
  });
});
