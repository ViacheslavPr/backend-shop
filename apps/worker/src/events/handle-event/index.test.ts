import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { changeOrderStatus, createOrder, createProduct, registerUser, updateProductPrice } from '@orders/core';
import { CATALOG_GENERATION_KEY, productKey, productListKey } from '@orders/core';
import { ANNA, rejectionOf, stableLogLine, waitForRedisReady } from '@orders/core/testing';
import type { EventEnvelope } from '@orders/contracts';
import { testPrisma, truncateAll } from '@orders/core/testing';
import { freePort } from '@orders/core/testing';
import type { LogLine } from '@orders/core/testing';
import { decodeEvent } from '../decode-event/index.ts';
import { handleEvent, NOTIFICATION_MESSAGE } from './index.ts';
import { buildTestWorker } from '../../testing/build-test-worker/index.ts';
import { claimOfType } from '../../testing/claimed-events/index.ts';
import { flushRedis } from '../../testing/redis/index.ts';
import { LEVEL_INFO } from '@orders/core/testing';
import { EVENT_VERSION } from '@orders/contracts';

const businessDeps = { prisma: testPrisma };
const EVENT_ID = '00000000-0000-4000-8000-0000000000bb';
const OCCURRED_AT = '2026-01-01T10:00:00.000Z';
const EMAIL = 'notify-me@example.com';
const USER_NAME = 'Notifiable Person';

const worker = buildTestWorker();

function priceChanged(productId: number): EventEnvelope {
  return {
    id: EVENT_ID,
    type: 'product.price_changed',
    version: EVENT_VERSION,
    occurredAt: OCCURRED_AT,
    payload: { productId, oldPriceMinor: 100, newPriceMinor: 200 },
  };
}

function productCreated(productId: number): EventEnvelope {
  return { id: EVENT_ID, type: 'product.created', version: EVENT_VERSION, occurredAt: OCCURRED_AT, payload: { productId } };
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

describe('NOTIFICATION_MESSAGE', () => {
  it('names each notification the worker logs (operators grep for these)', () => {
    expect(NOTIFICATION_MESSAGE).toEqual({
      orderCreated: 'notification: order created',
      orderStatusChanged: 'notification: order status changed',
    });
  });
});

describe('handleEvent product.price_changed', () => {
  async function seedCache(): Promise<void> {
    await worker.redis.set(productKey(7), 'product-7');
    await worker.redis.set(productListKey(), 'list');
    await worker.redis.set(productKey(8), 'product-8');
    await worker.redis.set(CATALOG_GENERATION_KEY, 'generation-before');
  }

  it('deletes the product and list keys, keeps another product and renews the generation token', async () => {
    // Arrange
    await seedCache();

    // Act
    await handleEvent(worker.deps, priceChanged(7));

    // Assert
    expect(await worker.redis.get(productKey(7))).toBeNull();
    expect(await worker.redis.get(productListKey())).toBeNull();
    expect(await worker.redis.get(productKey(8))).toBe('product-8');
    const generation = await worker.redis.get(CATALOG_GENERATION_KEY);
    expect(generation).not.toBeNull();
    expect(generation).not.toBe('generation-before');
  });

  it('is idempotent: handling the same event again resolves and keeps the other product', async () => {
    // Arrange
    await seedCache();
    await handleEvent(worker.deps, priceChanged(7));
    await worker.redis.set(productKey(8), 'product-8-again');

    // Act
    await handleEvent(worker.deps, priceChanged(7));

    // Assert
    expect(await worker.redis.get(productKey(7))).toBeNull();
    expect(await worker.redis.get(productListKey())).toBeNull();
    expect(await worker.redis.get(productKey(8))).toBe('product-8-again');
  });

  it('succeeds when the keys do not exist at all', async () => {
    // Act
    await handleEvent(worker.deps, priceChanged(7));

    // Assert
    expect(await worker.redis.dbsize()).toBe(1);
    expect(await worker.redis.get(CATALOG_GENERATION_KEY)).not.toBeNull();
  });

  it('writes no log line at all', async () => {
    // Act
    await handleEvent(worker.deps, priceChanged(7));

    // Assert
    expect(worker.logLines()).toEqual([]);
  });

  it('rejects with the ioredis error when Redis is unavailable', async () => {
    // Arrange
    const down = buildTestWorker({ redisUrl: `redis://127.0.0.1:${await freePort()}/15` });

    try {
      // Act
      const error = await rejectionOf(handleEvent(down.deps, priceChanged(7)));

      // Assert
      expect(error).toBeInstanceOf(Error);
      expect(error).toHaveProperty('message', "Stream isn't writeable and enableOfflineQueue options is false");
    } finally {
      await down.close();
    }
  });
});

describe('handleEvent notifications', () => {
  async function createdEvent(): Promise<{ envelope: EventEnvelope; orderId: number; userId: number }> {
    const user = await registerUser(businessDeps, { email: EMAIL, name: USER_NAME, password: ANNA.password });
    const { product } = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    const { order } = await createOrder(businessDeps, {
      userId: user.id,
      idempotencyKey: '22222222-2222-4222-8222-222222222222',
      items: [{ productId: product.id, quantity: 3 }],
    });
    return { envelope: decodeEvent(await claimOfType('order.created')), orderId: order.id, userId: user.id };
  }

  it('logs order.created with exactly the notification fields', async () => {
    // Arrange
    const { envelope, orderId, userId } = await createdEvent();

    // Act
    await handleEvent(worker.deps, envelope);

    // Assert
    expect(worker.logLines().map(stableLogLine)).toEqual([
      {
        level: LEVEL_INFO,
        service: 'worker-test',
        msg: NOTIFICATION_MESSAGE.orderCreated,
        notification: 'order.created',
        eventId: envelope.id,
        orderId,
        userId,
        totalMinor: 3000,
        itemCount: 1,
      },
    ]);
  });

  it('counts itemCount as the number of order lines, not units', async () => {
    // Arrange
    const user = await registerUser(businessDeps, { email: EMAIL, name: USER_NAME, password: ANNA.password });
    const { product: first } = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    const { product: second } = await createProduct(businessDeps, { name: 'Mouse', priceMinor: 500 });
    await createOrder(businessDeps, {
      userId: user.id,
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      items: [
        { productId: first.id, quantity: 5 },
        { productId: second.id, quantity: 1 },
      ],
    });
    const row = await claimOfType('order.created');

    // Act
    await handleEvent(worker.deps, decodeEvent(row));

    // Assert
    expect(worker.logLines()).toEqual([expect.objectContaining({ totalMinor: 5500, itemCount: 2 })]);
  });

  it('logs order.status_changed with exactly the notification fields', async () => {
    // Arrange
    const { orderId, userId } = await createdEvent();
    await changeOrderStatus(businessDeps, { orderId, toStatus: 'CONFIRMED' });
    const envelope = decodeEvent(await claimOfType('order.status_changed'));

    // Act
    await handleEvent(worker.deps, envelope);

    // Assert
    expect(worker.logLines().map(stableLogLine)).toEqual([
      {
        level: LEVEL_INFO,
        service: 'worker-test',
        msg: NOTIFICATION_MESSAGE.orderStatusChanged,
        notification: 'order.status_changed',
        eventId: envelope.id,
        orderId,
        userId,
        fromStatus: 'CREATED',
        toStatus: 'CONFIRMED',
      },
    ]);
  });

  it('keeps the email, the user name and passwords out of the whole log output', async () => {
    // Arrange
    const { envelope, orderId } = await createdEvent();
    await changeOrderStatus(businessDeps, { orderId, toStatus: 'CONFIRMED' });
    const changedRow = await claimOfType('order.status_changed');

    // Act
    await handleEvent(worker.deps, envelope);
    await handleEvent(worker.deps, decodeEvent(changedRow));

    // Assert
    const output = worker.rawLines.join('');
    expect(output).toContain(NOTIFICATION_MESSAGE.orderCreated);
    expect(output).toContain(NOTIFICATION_MESSAGE.orderStatusChanged);
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(USER_NAME);
    expect(output.toLowerCase()).not.toContain('password');
  });

  it('is repeatable: the same event logs the same line again and changes no database row', async () => {
    // Arrange
    const { envelope } = await createdEvent();
    const before = await testPrisma.outboxEvent.findMany({ orderBy: { id: 'asc' } });

    // Act
    await handleEvent(worker.deps, envelope);
    await handleEvent(worker.deps, envelope);

    // Assert
    const lines = worker.logLines().map(stableLogLine);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual(lines[1]);
    expect(await testPrisma.outboxEvent.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
  });

  it('does not touch the cache for a notification event', async () => {
    // Arrange
    const { envelope } = await createdEvent();
    await worker.redis.set(productKey(1), 'cached');

    // Act
    await handleEvent(worker.deps, envelope);

    // Assert
    expect(await worker.redis.keys('*')).toEqual([productKey(1)]);
  });
});

describe('handleEvent with a real price change', () => {
  it('invalidates the product written by updateProductPrice', async () => {
    // Arrange
    const { product } = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    await updateProductPrice(businessDeps, { productId: product.id, priceMinor: 1200 });
    await worker.redis.set(productKey(product.id), 'stale');
    const row = await claimOfType('product.price_changed');

    // Act
    await handleEvent(worker.deps, decodeEvent(row));

    // Assert
    expect(await worker.redis.get(productKey(product.id))).toBeNull();
  });
});

describe('handleEvent product.created', () => {
  async function seedCache(): Promise<void> {
    await worker.redis.set(productListKey(), 'list');
    await worker.redis.set(productKey(7), 'product-7');
    await worker.redis.set(productKey(8), 'product-8');
    await worker.redis.set(CATALOG_GENERATION_KEY, 'generation-before');
  }

  it('deletes only the list key, keeps every product key and renews the generation token', async () => {
    // Arrange
    await seedCache();

    // Act
    await handleEvent(worker.deps, productCreated(7));

    // Assert
    expect(await worker.redis.get(productListKey())).toBeNull();
    expect(await worker.redis.mget(productKey(7), productKey(8))).toEqual(['product-7', 'product-8']);
    const generation = await worker.redis.get(CATALOG_GENERATION_KEY);
    expect(generation).not.toBeNull();
    expect(generation).not.toBe('generation-before');
  });

  it('is idempotent: handling the same event again drops a re-cached list and renews the generation again', async () => {
    // Arrange
    await seedCache();
    await handleEvent(worker.deps, productCreated(7));
    await worker.redis.set(productListKey(), 'list-again');
    const firstGeneration = await worker.redis.get(CATALOG_GENERATION_KEY);

    // Act
    await handleEvent(worker.deps, productCreated(7));

    // Assert
    expect(await worker.redis.get(productListKey())).toBeNull();
    expect(await worker.redis.mget(productKey(7), productKey(8))).toEqual(['product-7', 'product-8']);
    expect(await worker.redis.get(CATALOG_GENERATION_KEY)).not.toBe(firstGeneration);
  });

  it('writes no log line at all', async () => {
    // Act
    await handleEvent(worker.deps, productCreated(7));

    // Assert
    expect(worker.logLines()).toEqual([]);
  });

  it('rejects with the ioredis error when Redis is unavailable and leaves the cache untouched', async () => {
    // Arrange
    await seedCache();
    const down = buildTestWorker({ redisUrl: `redis://127.0.0.1:${await freePort()}/15` });

    try {
      // Act
      const error = await rejectionOf(handleEvent(down.deps, productCreated(7)));

      // Assert
      expect(error).toBeInstanceOf(Error);
      expect(error).toHaveProperty('message', "Stream isn't writeable and enableOfflineQueue options is false");
      expect(await worker.redis.mget(productListKey(), CATALOG_GENERATION_KEY)).toEqual(['list', 'generation-before']);
    } finally {
      await down.close();
    }
  });

  it('invalidates the list for the event written by a real createProduct', async () => {
    // Arrange
    await worker.redis.set(productListKey(), 'stale-list');
    const { product } = await createProduct(businessDeps, { name: 'Keyboard', priceMinor: 1000 });
    const envelope = decodeEvent(await claimOfType('product.created'));

    // Act
    await handleEvent(worker.deps, envelope);

    // Assert
    expect(envelope.payload).toEqual({ productId: product.id });
    expect(await worker.redis.get(productListKey())).toBeNull();
  });
});
