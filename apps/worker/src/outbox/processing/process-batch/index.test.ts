import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MS_PER_SECOND, changeOrderStatus, createOrder, createProduct, registerUser, updateProductPrice } from '@orders/core';
import { CATALOG_GENERATION_KEY, productKey, productListKey } from '@orders/core';
import { waitForRedisReady } from '@orders/core/testing';
import { testPrisma, truncateAll } from '@orders/core/testing';
import { freePort } from '@orders/core/testing';
import type { LogLine } from '@orders/core/testing';
import { drain } from '../drain/index.ts';
import { EVENT_DEAD_MESSAGE, EVENT_FAILED_MESSAGE, processBatch } from './index.ts';
import { buildTestWorker } from '../../../testing/build-test-worker/index.ts';
import type { TestWorker } from '../../../testing/build-test-worker/index.ts';
import { flushRedis } from '../../../testing/redis/index.ts';
import { insertRawEvent, makeRetriesDue, readOutbox } from '../../../testing/outbox-rows/index.ts';
import type { OutboxRowSnapshot } from '../../../testing/outbox-rows/index.ts';
import { LEVEL_ERROR, LEVEL_INFO, LEVEL_WARN } from '@orders/core/testing';
import { EVENT_VERSION } from '@orders/contracts';
import { NOTIFICATION_MESSAGE } from '../../../events/handle-event/index.ts';

const businessDeps = { prisma: testPrisma };
const worker = buildTestWorker();

const T0 = Date.parse('2026-01-01T10:00:00.000Z');
const UNSUPPORTED_VERSION = EVENT_VERSION + 1;
const UNSUPPORTED_VERSION_ERROR = `InvalidEventError: unsupported event version ${String(UNSUPPORTED_VERSION)} for order.created`;
const REDIS_DOWN_ERROR = "Error: Stream isn't writeable and enableOfflineQueue options is false";

function eventId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function at(n: number): Date {
  return new Date(T0 + n * MS_PER_SECOND);
}

// A valid order.created event; `n` fixes id and occurred_at, so ordering is by n.
async function seedValid(n: number): Promise<OutboxRowSnapshot> {
  return insertRawEvent({
    id: eventId(n),
    type: 'order.created',
    payload: { orderId: n, userId: 1, totalMinor: 100, items: [{ productId: 1, quantity: 1, unitPriceMinor: 100 }] },
    occurredAt: at(n),
  });
}

async function seedUnsupportedVersion(n: number): Promise<OutboxRowSnapshot> {
  return insertRawEvent({
    id: eventId(n),
    type: 'order.created',
    version: UNSUPPORTED_VERSION,
    payload: { orderId: n, userId: 1, totalMinor: 100, items: [] },
    occurredAt: at(n),
  });
}

async function seedProductCreated(n: number, productId: number): Promise<OutboxRowSnapshot> {
  return insertRawEvent({ id: eventId(n), type: 'product.created', payload: { productId }, occurredAt: at(n) });
}

async function seedPriceChanged(n: number, productId: number): Promise<OutboxRowSnapshot> {
  return insertRawEvent({
    id: eventId(n),
    type: 'product.price_changed',
    payload: { productId, oldPriceMinor: 100, newPriceMinor: 200 },
    occurredAt: at(n),
  });
}

function processed(row: OutboxRowSnapshot): OutboxRowSnapshot {
  return { ...row, processedAt: expect.any(Date) };
}

function failedOnce(row: OutboxRowSnapshot, attempts: number, lastError: string): OutboxRowSnapshot {
  return { ...row, attempts, lastError };
}

// Log lines without the volatile fields.
function stable(line: LogLine): LogLine {
  const { time, pid, hostname, ...rest } = line;
  return rest;
}

function linesWithMessage(source: TestWorker, msg: string): LogLine[] {
  return source.logLines().filter((line) => line.msg === msg);
}

function notificationEventIds(source: TestWorker): unknown[] {
  return source.logLines().filter((line) => 'notification' in line).map((line) => line.eventId);
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

async function installFailingUpdateTrigger(id: string): Promise<void> {
  await testPrisma.$executeRawUnsafe(`
    CREATE FUNCTION fail_second_outbox_update() RETURNS trigger AS $$
    BEGIN
      IF NEW.id = '${id}'::uuid THEN
        RAISE EXCEPTION 'forced failure for second outbox event';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`);
  await testPrisma.$executeRawUnsafe(`
    CREATE TRIGGER fail_second_outbox_update BEFORE UPDATE ON outbox_events
    FOR EACH ROW EXECUTE FUNCTION fail_second_outbox_update()`);
}

async function dropFailingUpdateTrigger(): Promise<void> {
  await testPrisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS fail_second_outbox_update ON outbox_events');
  await testPrisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS fail_second_outbox_update()');
}

beforeAll(async () => {
  await waitForRedisReady(worker.redis);
});

afterAll(async () => {
  await worker.close();
});

beforeEach(async () => {
  await truncateAll();
  await flushRedis(worker.redis);
  worker.rawLines.length = 0;
});

describe('processBatch success', () => {
  it('processes product.created, order.created, order.status_changed and product.price_changed from real business operations in one batch', async () => {
    // Arrange
    const user = await registerUser(businessDeps, { email: 'buyer@example.com', name: 'Buyer', password: 'password-1234' });
    const product = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    const { order } = await createOrder(businessDeps, {
      userId: user.id,
      idempotencyKey: '22222222-2222-4222-8222-222222222222',
      items: [{ productId: product.id, quantity: 2 }],
    });
    await changeOrderStatus(businessDeps, { orderId: order.id, toStatus: 'CONFIRMED' });
    await updateProductPrice(businessDeps, { productId: product.id, priceMinor: 1200 });
    await worker.redis.set(productKey(product.id), 'stale-product');
    await worker.redis.set(productListKey(), 'stale-list');
    await worker.redis.set(productKey(product.id + 1), 'other-product');
    const before = await readOutbox();
    worker.rawLines.length = 0;

    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 4, failed: 0 });
    expect(before.map((row) => row.type)).toEqual(['product.created', 'order.created', 'order.status_changed', 'product.price_changed']);
    expect(await readOutbox()).toEqual(before.map((row) => ({ ...row, processedAt: expect.any(Date) })));
    const [, created, changed] = before;
    expect(worker.logLines().map(stable)).toEqual([
      {
        level: LEVEL_INFO,
        service: 'worker-test',
        msg: NOTIFICATION_MESSAGE.orderCreated,
        notification: 'order.created',
        eventId: created?.id,
        orderId: order.id,
        userId: user.id,
        totalMinor: 2000,
        itemCount: 1,
      },
      {
        level: LEVEL_INFO,
        service: 'worker-test',
        msg: NOTIFICATION_MESSAGE.orderStatusChanged,
        notification: 'order.status_changed',
        eventId: changed?.id,
        orderId: order.id,
        userId: user.id,
        fromStatus: 'CREATED',
        toStatus: 'CONFIRMED',
      },
    ]);
    expect(await worker.redis.get(productKey(product.id))).toBeNull();
    expect(await worker.redis.get(productListKey())).toBeNull();
    expect(await worker.redis.get(productKey(product.id + 1))).toBe('other-product');
    expect(await worker.redis.get(CATALOG_GENERATION_KEY)).not.toBeNull();
  });

  it('returns { claimed: 0, failed: 0 } and logs nothing for an empty outbox', async () => {
    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 0, failed: 0 });
    expect(worker.rawLines).toEqual([]);
    expect(await readOutbox()).toEqual([]);
  });

  it('does not touch rows that are already processed', async () => {
    // Arrange
    const done = await insertRawEvent({
      id: eventId(1),
      type: 'order.created',
      payload: { orderId: 1, userId: 1, totalMinor: 100, items: [] },
      occurredAt: at(1),
    });
    await testPrisma.outboxEvent.update({ where: { id: done.id }, data: { processedAt: at(5) } });
    const before = await readOutbox();

    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 0, failed: 0 });
    expect(await readOutbox()).toEqual(before);
    expect(worker.rawLines).toEqual([]);
  });

  it('respects batchSize: claims exactly batchSize oldest rows and leaves the rest untouched', async () => {
    // Arrange
    const [one, two, three] = [await seedValid(1), await seedValid(2), await seedValid(3)];

    // Act
    const result = await processBatch(worker.deps, { ...worker.settings, batchSize: 2 });

    // Assert
    expect(result).toEqual({ claimed: 2, failed: 0 });
    expect(await readOutbox()).toEqual([processed(one), processed(two), three]);
  });
});

describe('processBatch mixed batch and retry', () => {
  it('processes the valid events around an unsupported-version one and records the failure', async () => {
    // Arrange
    const first = await seedValid(1);
    const bad = await seedUnsupportedVersion(2);
    const last = await seedValid(3);

    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 3, failed: 1 });
    expect(await readOutbox()).toEqual([processed(first), failedOnce(bad, 1, UNSUPPORTED_VERSION_ERROR), processed(last)]);
    expect(worker.logLines().filter((line) => 'notification' in line).map((line) => line.eventId)).toEqual([
      first.id,
      last.id,
    ]);
    const warnings = linesWithMessage(worker, EVENT_FAILED_MESSAGE);
    expect(warnings).toEqual([expect.objectContaining({ level: LEVEL_WARN, eventId: bad.id, attempts: 1 })]);
    expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([]);
  });

  it('retries only the failed event on the next batch', async () => {
    // Arrange
    const first = await seedValid(1);
    const bad = await seedUnsupportedVersion(2);
    const last = await seedValid(3);
    await processBatch(worker.deps, worker.settings);
    await makeRetriesDue();
    worker.rawLines.length = 0;

    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 1, failed: 1 });
    expect(await readOutbox()).toEqual([processed(first), failedOnce(bad, 2, UNSUPPORTED_VERSION_ERROR), processed(last)]);
    expect(notificationEventIds(worker)).toEqual([]);
    expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toEqual([
      expect.objectContaining({ level: LEVEL_WARN, eventId: bad.id, attempts: 2 }),
    ]);
  });

  it('does not retry the failed event before its pause ends: the next batch claims nothing and changes nothing', async () => {
    // Arrange
    const first = await seedValid(1);
    const bad = await seedUnsupportedVersion(2);
    await processBatch(worker.deps, worker.settings);
    worker.rawLines.length = 0;

    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 0, failed: 0 });
    expect(await readOutbox()).toEqual([processed(first), failedOnce(bad, 1, UNSUPPORTED_VERSION_ERROR)]);
    expect(worker.rawLines).toEqual([]);
  });

  it('keeps the processed rows unchanged across the retry batch', async () => {
    // Arrange
    await seedValid(1);
    await seedUnsupportedVersion(2);
    await processBatch(worker.deps, worker.settings);
    await makeRetriesDue();
    const afterFirst = await readOutbox();

    // Act
    await processBatch(worker.deps, worker.settings);

    // Assert
    const afterSecond = await readOutbox();
    expect(afterSecond[0]).toEqual(afterFirst[0]);
  });
});

describe('processBatch attempts cap', () => {
  it('marks the event dead on the second failure with maxAttempts 2: one error line, then it is never claimed again', async () => {
    // Arrange
    const bad = await seedUnsupportedVersion(1);
    const settings = { ...worker.settings, maxAttempts: 2 };
    await processBatch(worker.deps, settings);
    await makeRetriesDue();

    // Act
    const second = await processBatch(worker.deps, settings);

    // Assert
    expect(second).toEqual({ claimed: 1, failed: 1 });
    expect(await readOutbox()).toEqual([failedOnce(bad, 2, UNSUPPORTED_VERSION_ERROR)]);
    expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toEqual([
      expect.objectContaining({ level: LEVEL_WARN, eventId: bad.id, attempts: 1 }),
    ]);
    expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([
      expect.objectContaining({
        level: LEVEL_ERROR,
        eventId: bad.id,
        type: 'order.created',
        attempts: 2,
        lastError: UNSUPPORTED_VERSION_ERROR,
      }),
    ]);

    // Act: a third batch must ignore the dead row, even with its pause over
    await makeRetriesDue();
    worker.rawLines.length = 0;
    const third = await processBatch(worker.deps, settings);

    // Assert
    expect(third).toEqual({ claimed: 0, failed: 0 });
    expect(await readOutbox()).toEqual([failedOnce(bad, 2, UNSUPPORTED_VERSION_ERROR)]);
    expect(worker.rawLines).toEqual([]);
  });

  it('boundary: maxAttempts 1 makes the event dead on its first failure', async () => {
    // Arrange
    const bad = await seedUnsupportedVersion(1);

    // Act
    const result = await processBatch(worker.deps, { ...worker.settings, maxAttempts: 1 });

    // Assert
    expect(result).toEqual({ claimed: 1, failed: 1 });
    expect(await readOutbox()).toEqual([failedOnce(bad, 1, UNSUPPORTED_VERSION_ERROR)]);
    expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toEqual([]);
    expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([
      expect.objectContaining({ level: LEVEL_ERROR, eventId: bad.id, type: 'order.created', attempts: 1, lastError: UNSUPPORTED_VERSION_ERROR }),
    ]);
  });

  it('boundary: with maxAttempts 3 the second failure is still a warning, not dead', async () => {
    // Arrange
    const bad = await seedUnsupportedVersion(1);
    const settings = { ...worker.settings, maxAttempts: 3 };
    await processBatch(worker.deps, settings);
    await makeRetriesDue();

    // Act
    await processBatch(worker.deps, settings);

    // Assert
    expect(await readOutbox()).toEqual([failedOnce(bad, 2, UNSUPPORTED_VERSION_ERROR)]);
    expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([]);
    expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toHaveLength(2);
  });
});

describe('processBatch with Redis unavailable', () => {
  it('records the ioredis error for product.price_changed and succeeds once Redis is back', async () => {
    // Arrange
    const price = await seedPriceChanged(1, 7);
    const down = buildTestWorker({ redisUrl: `redis://127.0.0.1:${await freePort()}/15` });
    await worker.redis.set(productKey(7), 'stale');
    await worker.redis.set(productListKey(), 'stale-list');

    try {
      // Act
      const failedResult = await processBatch(down.deps, down.settings);

      // Assert
      expect(failedResult).toEqual({ claimed: 1, failed: 1 });
      expect(await readOutbox()).toEqual([failedOnce(price, 1, REDIS_DOWN_ERROR)]);
      expect(await worker.redis.get(productKey(7))).toBe('stale');
    } finally {
      await down.close();
    }

    // Act: the same event with a working Redis, once its retry pause is over
    await makeRetriesDue();
    const okResult = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(okResult).toEqual({ claimed: 1, failed: 0 });
    expect(await readOutbox()).toEqual([{ ...processed(price), attempts: 1, lastError: REDIS_DOWN_ERROR }]);
    expect(await worker.redis.get(productKey(7))).toBeNull();
    expect(await worker.redis.get(productListKey())).toBeNull();
  });

  it('records the ioredis error for product.created, keeps the stale list, and drops it once Redis is back', async () => {
    // Arrange
    const created = await seedProductCreated(1, 7);
    const down = buildTestWorker({ redisUrl: `redis://127.0.0.1:${await freePort()}/15` });
    await worker.redis.set(productListKey(), 'stale-list');
    await worker.redis.set(productKey(7), 'product-7');

    try {
      // Act
      const failedResult = await processBatch(down.deps, down.settings);

      // Assert
      expect(failedResult).toEqual({ claimed: 1, failed: 1 });
      expect(await readOutbox()).toEqual([failedOnce(created, 1, REDIS_DOWN_ERROR)]);
      expect(await worker.redis.get(productListKey())).toBe('stale-list');
    } finally {
      await down.close();
    }

    // Act: the same event with a working Redis, once its retry pause is over
    await makeRetriesDue();
    const okResult = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(okResult).toEqual({ claimed: 1, failed: 0 });
    expect(await readOutbox()).toEqual([{ ...processed(created), attempts: 1, lastError: REDIS_DOWN_ERROR }]);
    expect(await worker.redis.get(productListKey())).toBeNull();
    expect(await worker.redis.get(productKey(7))).toBe('product-7');
  });

  it('still processes order events while Redis is down', async () => {
    // Arrange
    const created = await seedValid(1);
    const price = await seedPriceChanged(2, 7);
    const down = buildTestWorker({ redisUrl: `redis://127.0.0.1:${await freePort()}/15` });

    try {
      // Act
      const result = await processBatch(down.deps, down.settings);

      // Assert
      expect(result).toEqual({ claimed: 2, failed: 1 });
      expect(await readOutbox()).toEqual([processed(created), failedOnce(price, 1, REDIS_DOWN_ERROR)]);
    } finally {
      await down.close();
    }
  });
});

describe('processBatch database errors', () => {
  it('rolls back the whole batch when marking the second event fails, then processes both on the next batch', async () => {
    // Arrange
    const first = await seedValid(1);
    const second = await seedValid(2);
    await installFailingUpdateTrigger(second.id);

    try {
      // Act
      const error = await rejectionOf(processBatch(worker.deps, worker.settings));

      // Assert
      expect(error).toBeInstanceOf(Error);
      expect(error).toHaveProperty('message', expect.stringContaining('forced failure for second outbox event'));
      expect(await readOutbox()).toEqual([first, second]);
      expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toEqual([]);
      expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([]);
    } finally {
      await dropFailingUpdateTrigger();
    }

    // Act: trigger removed
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 2, failed: 0 });
    expect(await readOutbox()).toEqual([processed(first), processed(second)]);
  });
});

describe('processBatch failure logs and rollback', () => {
  it('logs no dead line for a batch that rolls back, and exactly one after the retry commits', async () => {
    // Arrange: A is one failure from dead; the later row B hits a database error
    const dying = await seedUnsupportedVersion(1);
    await testPrisma.outboxEvent.update({ where: { id: dying.id }, data: { attempts: 1 } });
    const dyingBefore = { ...dying, attempts: 1 };
    const later = await seedValid(2);
    const settings = { ...worker.settings, maxAttempts: 2 };
    await installFailingUpdateTrigger(later.id);

    try {
      // Act
      const error = await rejectionOf(processBatch(worker.deps, settings));

      // Assert: everything rolled back, nothing reported about the rolled-back batch
      expect(error).toHaveProperty('message', expect.stringContaining('forced failure for second outbox event'));
      expect(await readOutbox()).toEqual([dyingBefore, later]);
      expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toEqual([]);
      expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([]);
    } finally {
      await dropFailingUpdateTrigger();
    }

    // Act: the retry commits
    const result = await processBatch(worker.deps, settings);

    // Assert
    expect(result).toEqual({ claimed: 2, failed: 1 });
    expect(await readOutbox()).toEqual([failedOnce(dying, 2, UNSUPPORTED_VERSION_ERROR), processed(later)]);
    expect(linesWithMessage(worker, EVENT_DEAD_MESSAGE)).toEqual([
      expect.objectContaining({ level: LEVEL_ERROR, eventId: dying.id, type: 'order.created', attempts: 2, lastError: UNSUPPORTED_VERSION_ERROR }),
    ]);
    expect(linesWithMessage(worker, EVENT_FAILED_MESSAGE)).toEqual([]);
  });
});

describe('processBatch concurrency', () => {
  it('two concurrent batches over 6 events process every event exactly once', async () => {
    // Arrange
    const rows = [await seedValid(1), await seedValid(2), await seedValid(3), await seedValid(4), await seedValid(5), await seedValid(6)];
    const second = buildTestWorker({ settings: { batchSize: 3 } });
    const settings = { ...worker.settings, batchSize: 3 };

    try {
      // Act
      const [a, b] = await Promise.all([processBatch(worker.deps, settings), processBatch(second.deps, second.settings)]);

      // Assert
      expect(a.claimed + b.claimed).toBe(6);
      expect(a.failed + b.failed).toBe(0);
      expect(await readOutbox()).toEqual(rows.map(processed));
      const notified = [...notificationEventIds(worker), ...notificationEventIds(second)];
      expect([...notified].map(String).sort()).toEqual(rows.map((row) => row.id).sort());
    } finally {
      await second.close();
    }
  });

  it('skips rows locked by another transaction and claims only the free ones', async () => {
    // Arrange
    const [one, two, three, four] = [await seedValid(1), await seedValid(2), await seedValid(3), await seedValid(4)];
    let result: { claimed: number; failed: number } | undefined;

    // Act: hold the two oldest rows locked while a batch runs
    await testPrisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM outbox_events WHERE id IN (${one.id}::uuid, ${two.id}::uuid) FOR UPDATE`;
      result = await processBatch(worker.deps, worker.settings);
    });

    // Assert
    expect(result).toEqual({ claimed: 2, failed: 0 });
    expect(await readOutbox()).toEqual([one, two, processed(three), processed(four)]);
    expect(notificationEventIds(worker)).toEqual([three.id, four.id]);
  });
});

describe('drain', () => {
  it('processes 5 events with batchSize 2 in one call (batches of 2, 2, 1)', async () => {
    // Arrange
    const rows = [await seedValid(1), await seedValid(2), await seedValid(3), await seedValid(4), await seedValid(5)];

    // Act
    await drain(worker.deps, { ...worker.settings, batchSize: 2 });

    // Assert
    expect(await readOutbox()).toEqual(rows.map(processed));
  });

  it('processes 4 events with batchSize 2 in one call (batches of 2, 2, 0)', async () => {
    // Arrange
    const rows = [await seedValid(1), await seedValid(2), await seedValid(3), await seedValid(4)];

    // Act
    await drain(worker.deps, { ...worker.settings, batchSize: 2 });

    // Assert
    expect(await readOutbox()).toEqual(rows.map(processed));
  });

  it('with an already aborted signal finishes the first batch and starts no further one', async () => {
    // Arrange
    const [one, two, three, four, five] = [await seedValid(1), await seedValid(2), await seedValid(3), await seedValid(4), await seedValid(5)];
    const controller = new AbortController();
    controller.abort();

    // Act
    await drain(worker.deps, { ...worker.settings, batchSize: 2 }, controller.signal);

    // Assert
    expect(await readOutbox()).toEqual([processed(one), processed(two), three, four, five]);
  });

  it('with a live (not aborted) signal drains everything', async () => {
    // Arrange
    const rows = [await seedValid(1), await seedValid(2), await seedValid(3), await seedValid(4), await seedValid(5)];

    // Act
    await drain(worker.deps, { ...worker.settings, batchSize: 2 }, new AbortController().signal);

    // Assert
    expect(await readOutbox()).toEqual(rows.map(processed));
  });

  it('resolves immediately on an empty outbox', async () => {
    // Act
    await drain(worker.deps, worker.settings);

    // Assert
    expect(await readOutbox()).toEqual([]);
    expect(worker.rawLines).toEqual([]);
  });

  it('stops after a full batch with failures: no hot loop, later events wait for the next tick', async () => {
    // Arrange
    const badOne = await seedUnsupportedVersion(1);
    const badTwo = await seedUnsupportedVersion(2);
    const valid = [await seedValid(3), await seedValid(4), await seedValid(5)];

    // Act
    await drain(worker.deps, { ...worker.settings, batchSize: 2 });

    // Assert
    expect(await readOutbox()).toEqual([
      failedOnce(badOne, 1, UNSUPPORTED_VERSION_ERROR),
      failedOnce(badTwo, 1, UNSUPPORTED_VERSION_ERROR),
      ...valid,
    ]);
  });

  it('stops after a non-full batch even when it had failures', async () => {
    // Arrange
    const bad = await seedUnsupportedVersion(1);
    const valid = await seedValid(2);

    // Act
    await drain(worker.deps, { ...worker.settings, batchSize: 3 });

    // Assert
    expect(await readOutbox()).toEqual([failedOnce(bad, 1, UNSUPPORTED_VERSION_ERROR), processed(valid)]);
  });
});
