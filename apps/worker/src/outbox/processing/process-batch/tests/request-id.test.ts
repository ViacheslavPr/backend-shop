import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EVENT_VERSION } from '@orders/contracts';
import {
  MS_PER_SECOND,
  REQUEST_ID_LOG_KEY,
  createOrder,
  createProduct,
  registerUser,
  runWithLogContext,
} from '@orders/core';
import {
  ANNA,
  LEVEL_ERROR,
  LEVEL_INFO,
  LEVEL_WARN,
  fixedUuid,
  stableLogLine,
  testPrisma,
  truncateAll,
  waitForRedisReady,
} from '@orders/core/testing';
import type { LogLine } from '@orders/core/testing';
import { NOTIFICATION_MESSAGE } from '../../../../events/handle-event/index.ts';
import { buildTestWorker } from '../../../../testing/build-test-worker/index.ts';
import { insertRawEvent } from '../../../../testing/outbox-rows/index.ts';
import { flushRedis } from '../../../../testing/redis/index.ts';
import type { OutboxRowSnapshot } from '../../../../testing/types.ts';
import { EVENT_DEAD_MESSAGE, EVENT_FAILED_MESSAGE, processBatch } from '../index.ts';

// The worker's side of the correlation: every line about an event carries the id of the request that wrote it (the
// row's request_id), whichever logger writes it and whether it is logged during the batch or after its commit.

const worker = buildTestWorker({ logLevel: 'debug' });
const T0 = Date.parse('2026-01-01T10:00:00.000Z');
const PROCESSED_MESSAGE = 'outbox event processed';
// The first failure is retried (a warning) with two attempts allowed, and is dead (an error) with one.
const TWO_ATTEMPTS = 2;
const ONE_ATTEMPT = 1;

function orderCreated(n: number, requestId?: string): Promise<OutboxRowSnapshot> {
  return insertRawEvent({
    id: fixedUuid(n),
    type: 'order.created',
    payload: { orderId: n, userId: 1, totalMinor: 100, items: [{ productId: 1, quantity: 1, unitPriceMinor: 100 }] },
    occurredAt: new Date(T0 + n * MS_PER_SECOND),
    ...(requestId === undefined ? {} : { requestId }),
  });
}

function unsupportedVersion(n: number, requestId: string): Promise<OutboxRowSnapshot> {
  return insertRawEvent({
    id: fixedUuid(n),
    type: 'order.created',
    version: EVENT_VERSION + 1,
    payload: { orderId: n, userId: 1, totalMinor: 100, items: [] },
    occurredAt: new Date(T0 + n * MS_PER_SECOND),
    requestId,
  });
}

/** Each line about an event as [message, eventId, requestId]: what a `jq` filter on requestId would follow. */
function eventLines(): unknown[][] {
  return worker
    .logLines()
    .filter((line: LogLine) => line.eventId !== undefined)
    .map((line) => [line.msg, line.eventId, line[REQUEST_ID_LOG_KEY]]);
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

describe('processBatch: the originating request id on every line about an event', () => {
  it('an event written inside a request: the notification and the processed line carry its requestId and eventId', async () => {
    // Arrange: the order is created the way a request creates it, inside its log context
    const businessDeps = { prisma: testPrisma, logger: worker.deps.logger };
    const user = await registerUser(businessDeps, {
      email: 'buyer@example.com',
      name: 'Buyer',
      password: ANNA.password,
    });
    const { product } = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    await testPrisma.outboxEvent.deleteMany();
    const { order } = await runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-order-1' }, async () =>
      createOrder(businessDeps, {
        userId: user.id,
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
        items: [{ productId: product.id, quantity: 1 }],
      }),
    );
    const [event] = await testPrisma.outboxEvent.findMany();
    worker.rawLines.length = 0;

    // Act
    await processBatch(worker.deps, worker.settings);

    // Assert
    const notification = worker
      .logLines()
      .filter((line) => line.msg === NOTIFICATION_MESSAGE.orderCreated)
      .map(stableLogLine);
    expect(notification).toEqual([
      {
        level: LEVEL_INFO,
        service: 'worker-test',
        msg: NOTIFICATION_MESSAGE.orderCreated,
        notification: 'order.created',
        [REQUEST_ID_LOG_KEY]: 'req-order-1',
        eventId: event?.id,
        orderId: order.id,
        userId: user.id,
        totalMinor: 1000,
        itemCount: 1,
      },
    ]);
    expect(eventLines()).toEqual([
      [NOTIFICATION_MESSAGE.orderCreated, event?.id, 'req-order-1'],
      [PROCESSED_MESSAGE, event?.id, 'req-order-1'],
    ]);
  });

  it("two events of two requests in one batch: each line carries its own event's request id", async () => {
    // Arrange
    const first = await orderCreated(1, 'req-a');
    const second = await orderCreated(2, 'req-b');

    // Act
    await processBatch(worker.deps, worker.settings);

    // Assert
    expect(eventLines()).toEqual([
      [NOTIFICATION_MESSAGE.orderCreated, first.id, 'req-a'],
      [NOTIFICATION_MESSAGE.orderCreated, second.id, 'req-b'],
      [PROCESSED_MESSAGE, first.id, 'req-a'],
      [PROCESSED_MESSAGE, second.id, 'req-b'],
    ]);
  });

  it('an event written outside a request (request_id NULL): its lines carry the eventId and no requestId', async () => {
    // Arrange
    const event = await orderCreated(1);

    // Act
    await processBatch(worker.deps, worker.settings);

    // Assert
    expect(eventLines()).toEqual([
      [NOTIFICATION_MESSAGE.orderCreated, event.id, undefined],
      [PROCESSED_MESSAGE, event.id, undefined],
    ]);
    expect(worker.logLines().filter((line) => REQUEST_ID_LOG_KEY in line)).toEqual([]);
  });

  it('"outbox event failed", logged after the batch commits, carries the request id of the failed event', async () => {
    // Arrange
    const bad = await unsupportedVersion(1, 'req-failing');

    // Act
    await processBatch(worker.deps, { ...worker.settings, maxAttempts: TWO_ATTEMPTS });

    // Assert
    expect(worker.logLines().filter((line) => line.msg === EVENT_FAILED_MESSAGE)).toEqual([
      expect.objectContaining({ level: LEVEL_WARN, eventId: bad.id, [REQUEST_ID_LOG_KEY]: 'req-failing', attempts: 1 }),
    ]);
  });

  it('"outbox event dead" carries the request id of the dead event', async () => {
    // Arrange
    const bad = await unsupportedVersion(1, 'req-dead');

    // Act
    await processBatch(worker.deps, { ...worker.settings, maxAttempts: ONE_ATTEMPT });

    // Assert
    expect(worker.logLines().filter((line) => line.msg === EVENT_DEAD_MESSAGE)).toEqual([
      expect.objectContaining({ level: LEVEL_ERROR, eventId: bad.id, [REQUEST_ID_LOG_KEY]: 'req-dead', attempts: 1 }),
    ]);
  });

  it("no line written after the batch, outside any event, carries an event's request id", async () => {
    // Arrange
    await orderCreated(1, 'req-done');
    await processBatch(worker.deps, worker.settings);
    worker.rawLines.length = 0;

    // Act
    worker.deps.logger.info('after the batch');

    // Assert
    expect(worker.logLines().map(stableLogLine)).toEqual([
      { level: LEVEL_INFO, service: 'worker-test', msg: 'after the batch' },
    ]);
  });
});
