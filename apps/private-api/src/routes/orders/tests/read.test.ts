import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { changeOrderStatus, encodeCursor, updateProductPrice } from '@orders/core';
import { API_KEY_HEADER, INT4_MAX, MAX_PAGE_LIMIT, OrderDto, OrderStatus, OrderStatusHistoryEntryDto, page, ProblemDetails } from '@orders/contracts';
import { truncateAll } from '@orders/core/testing';
import { bodyOf, expectProblem } from '@orders/core/testing';
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

const BASE_TIME = Date.parse('2026-01-01T00:00:00.000Z');

const testApp = buildTestApp();
const { app, prisma } = testApp;

const OrderPage = page(OrderDto);
const HistoryList = z.array(OrderStatusHistoryEntryDto);
const IssuePaths = z.object({ issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) })) });

let anna = 0;
let boris = 0;
let ticket = 0;
let keySeq = 0;

async function get(url: string, headers: Record<string, string> = { [API_KEY_HEADER]: TEST_API_KEY }): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers });
}

function issuePaths(response: LightMyRequestResponse): (string | number)[][] {
  const problem = ProblemDetails.parse(bodyOf(response));
  return IssuePaths.parse(problem.details).issues.map((issue) => issue.path);
}

async function insertOrder(userId: number, status: OrderStatus, createdAtOffsetMs: number, unitPriceMinor = 1000): Promise<number> {
  keySeq += 1;
  const createdAt = new Date(BASE_TIME + createdAtOffsetMs);
  const created = await prisma.order.create({
    data: {
      userId,
      idempotencyKey: `private-read-${keySeq}`,
      requestHash: `hash-${keySeq}`,
      status,
      createdAt,
      items: { create: [{ productId: ticket, quantity: 1, unitPriceMinor }] },
      statusHistory: { create: [{ fromStatus: null, toStatus: 'CREATED', changedAt: createdAt }] },
    },
    select: { id: true },
  });
  return created.id;
}

async function listPage(query: string): Promise<z.infer<typeof OrderPage>> {
  const response = await get(`/orders${query}`);
  expect(response.statusCode).toBe(200);
  return OrderPage.parse(bodyOf(response));
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  keySeq = 0;
  anna = (await prisma.user.create({ data: { email: 'anna@example.com', name: 'Anna', passwordHash: 'fixture' } })).id;
  boris = (await prisma.user.create({ data: { email: 'boris@example.com', name: 'Boris', passwordHash: 'fixture' } })).id;
  ticket = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: 1000 } })).id;
});

afterAll(async () => {
  await testApp.close();
});

describe('GET /orders?status=', () => {
  it('returns orders of both users in that status, newest first, and not orders in other statuses', async () => {
    const oldest = await insertOrder(anna, 'CREATED', 1000);
    const middle = await insertOrder(boris, 'CREATED', 2000);
    const newest = await insertOrder(anna, 'CREATED', 3000);
    await insertOrder(boris, 'CONFIRMED', 4000);
    await insertOrder(anna, 'SHIPPED', 5000);

    const result = await listPage('?status=CREATED');

    expect(result.items.map((order) => order.id)).toEqual([newest, middle, oldest]);
    expect(result.items.map((order) => order.userId)).toEqual([anna, boris, anna]);
    expect(result.items.every((order) => order.status === 'CREATED')).toBe(true);
    expect(result.nextCursor).toBeNull();
  });

  it('serialises each item as the full OrderDto', async () => {
    const id = await insertOrder(boris, 'SHIPPED', 1000, 1234);
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });

    const result = await listPage('?status=SHIPPED');

    expect(result).toEqual({
      items: [
        {
          id,
          userId: boris,
          status: 'SHIPPED',
          createdAt: row.createdAt.toISOString(),
          items: [{ productId: ticket, quantity: 1, unitPriceMinor: 1234 }],
          totalMinor: 1234,
        },
      ],
      nextCursor: null,
    });
  });

  it('answers { items: [], nextCursor: null } when no order has the status', async () => {
    await insertOrder(anna, 'CREATED', 1000);

    const response = await get('/orders?status=CONFIRMED');

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual({ items: [], nextCursor: null });
  });

  it('pages 3 orders by 2: two with a cursor, then one with null', async () => {
    const oldest = await insertOrder(anna, 'CREATED', 1000);
    const middle = await insertOrder(boris, 'CREATED', 2000);
    const newest = await insertOrder(anna, 'CREATED', 3000);

    const first = await listPage('?status=CREATED&limit=2');
    const second = await listPage(`?status=CREATED&limit=2&cursor=${first.nextCursor}`);

    expect(first.items.map((order) => order.id)).toEqual([newest, middle]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(second.items.map((order) => order.id)).toEqual([oldest]);
    expect(second.nextCursor).toBeNull();
  });

  it('accepts every OrderStatus value', async () => {
    const seeded = new Map<OrderStatus, number>();
    for (const status of OrderStatus.options) {
      seeded.set(status, await insertOrder(anna, status, 1000));
    }

    for (const status of OrderStatus.options) {
      const page = await listPage(`?status=${status}`);
      expect(page.items.map((order) => ({ id: order.id, status: order.status }))).toEqual([{ id: seeded.get(status), status }]);
    }
  });
});

describe('GET /orders: query validation', () => {
  it('rejects a missing status with 400 VALIDATION_FAILED at path [status]', async () => {
    const response = await get('/orders');

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['status']]);
  });

  it.each([
    { name: 'lowercase created', query: '?status=created' },
    { name: 'CANCELLED (not a status)', query: '?status=CANCELLED' },
    { name: 'empty', query: '?status=' },
    { name: 'repeated', query: '?status=CREATED&status=SHIPPED' },
  ])('rejects status $name with 400 VALIDATION_FAILED', async ({ query }) => {
    await insertOrder(anna, 'CREATED', 1000);

    const response = await get(`/orders${query}`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['status']]);
  });

  it('accepts limit=100 (last valid) and returns all 100 of 100 without a cursor', async () => {
    await prisma.$executeRaw`
      INSERT INTO orders (user_id, idempotency_key, request_hash, status, created_at, updated_at)
      SELECT ${anna}, 'bulk-' || n, 'hash', 'CREATED', now(), now() FROM generate_series(1, ${MAX_PAGE_LIMIT}::int) AS n`;

    const result = await listPage(`?status=CREATED&limit=${String(MAX_PAGE_LIMIT)}`);

    expect(result.items).toHaveLength(MAX_PAGE_LIMIT);
    expect(result.nextCursor).toBeNull();
  });

  it.each([
    { name: '101', limit: String(MAX_PAGE_LIMIT + 1) },
    { name: '0', limit: '0' },
    { name: '05', limit: '05' },
    { name: '1e1', limit: '1e1' },
  ])('rejects limit $name with 400 VALIDATION_FAILED', async ({ limit }) => {
    const response = await get(`/orders?status=CREATED&limit=${limit}`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['limit']]);
  });

  it('rejects cursor=zzz with 400 INVALID_CURSOR', async () => {
    const response = await get('/orders?status=CREATED&cursor=zzz');

    expectProblem(response, 400, 'INVALID_CURSOR');
  });

  it('accepts a well-formed cursor: it is a position, so a cursor from CREATED works with SHIPPED', async () => {
    await insertOrder(anna, 'CREATED', 3000);
    await insertOrder(anna, 'CREATED', 2000);
    await insertOrder(boris, 'SHIPPED', 4000);
    const shippedOlder = await insertOrder(boris, 'SHIPPED', 2500);
    const shippedOldest = await insertOrder(anna, 'SHIPPED', 1500);
    const createdFirstPage = await listPage('?status=CREATED&limit=1');

    const result = await listPage(`?status=SHIPPED&cursor=${createdFirstPage.nextCursor}`);

    // The cursor is the position of the newest CREATED order (3000): SHIPPED orders older than it remain, the one at 4000 does not
    expect(result.items.map((order) => order.id)).toEqual([shippedOlder, shippedOldest]);
    expect(result.nextCursor).toBeNull();
  });

  it('accepts a cursor at id int4 max (last valid)', async () => {
    const id = await insertOrder(anna, 'CREATED', 1000);

    const result = await listPage(
      `?status=CREATED&cursor=${encodeCursor({ createdAt: '2026-01-01T00:00:01.000000Z', id: INT4_MAX })}`,
    );

    expect(result.items.map((order) => order.id)).toEqual([id]);
  });

  it('rejects a cursor with id int4 max + 1 with 400 INVALID_CURSOR', async () => {
    const response = await get(
      `/orders?status=CREATED&cursor=${encodeCursor({ createdAt: '2026-01-01T00:00:01.000000Z', id: INT4_MAX + 1 })}`,
    );

    expectProblem(response, 400, 'INVALID_CURSOR');
  });
});

describe('GET /orders/:id', () => {
  it("returns the full OrderDto of any user's order", async () => {
    const id = await insertOrder(boris, 'CONFIRMED', 1000, 777);
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });

    const response = await get(`/orders/${id}`);

    expect(response.statusCode).toBe(200);
    expect(OrderDto.parse(bodyOf(response))).toEqual({
      id,
      userId: boris,
      status: 'CONFIRMED',
      createdAt: row.createdAt.toISOString(),
      items: [{ productId: ticket, quantity: 1, unitPriceMinor: 777 }],
      totalMinor: 777,
    });
  });

  it('keeps the price at the time of ordering after the product price changes', async () => {
    const id = await insertOrder(anna, 'CREATED', 1000, 1000);
    await updateProductPrice({ prisma }, { productId: ticket, priceMinor: 9999 });

    const response = await get(`/orders/${id}`);

    expect(OrderDto.parse(bodyOf(response))).toMatchObject({
      items: [{ productId: ticket, quantity: 1, unitPriceMinor: 1000 }],
      totalMinor: 1000,
    });
  });

  it('answers 404 NOT_FOUND with details { entity: "order" } for a missing order', async () => {
    const id = await insertOrder(anna, 'CREATED', 1000);

    const response = await get(`/orders/${id + 1}`);

    const problem = expectProblem(response, 404, 'NOT_FOUND');
    expect(problem.details).toEqual({ entity: 'order' });
  });

  it('accepts int4 max (last valid id) and answers 404 for it', async () => {
    const response = await get(`/orders/${INT4_MAX}`);

    expectProblem(response, 404, 'NOT_FOUND');
  });

  it.each([
    { name: '0', id: '0' },
    { name: 'int4 max + 1', id: String(INT4_MAX + 1) },
  ])('rejects id $name with 400 VALIDATION_FAILED', async ({ id }) => {
    const response = await get(`/orders/${id}`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['id']]);
  });
});

describe('GET /orders/:id/history', () => {
  it('returns [{ fromStatus: null, toStatus: CREATED, changedAt }] for a new order', async () => {
    const id = await insertOrder(boris, 'CREATED', 1000);
    const row = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: id } });

    const response = await get(`/orders/${id}/history`);

    expect(response.statusCode).toBe(200);
    expect(HistoryList.parse(bodyOf(response))).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: row.changedAt.toISOString() },
    ]);
  });

  it('returns entries in order after a status change and does not mix in another order', async () => {
    const id = await insertOrder(anna, 'CREATED', 1000);
    const untouched = await insertOrder(boris, 'CREATED', 2000);
    await changeOrderStatus({ prisma }, { orderId: id, toStatus: 'CONFIRMED' });
    const rows = await prisma.orderStatusHistory.findMany({
      where: { orderId: id },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
    });

    const response = await get(`/orders/${id}/history`);
    const untouchedResponse = await get(`/orders/${untouched}/history`);

    expect(rows).toHaveLength(2);
    expect(HistoryList.parse(bodyOf(response))).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: rows[0]?.changedAt.toISOString() },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: rows[1]?.changedAt.toISOString() },
    ]);
    expect(HistoryList.parse(bodyOf(untouchedResponse))).toHaveLength(1);
  });

  it('answers 404 NOT_FOUND with details { entity: "order" } for a missing order', async () => {
    const id = await insertOrder(anna, 'CREATED', 1000);

    const response = await get(`/orders/${id + 1}/history`);

    expect(expectProblem(response, 404, 'NOT_FOUND').details).toEqual({ entity: 'order' });
  });

  it.each([
    { name: '0', id: '0' },
    { name: 'int4 max + 1', id: String(INT4_MAX + 1) },
  ])('rejects id $name with 400 VALIDATION_FAILED', async ({ id }) => {
    const response = await get(`/orders/${id}/history`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['id']]);
  });
});

describe('order reads require the API key', () => {
  it.each([
    { name: 'GET /orders', url: '/orders?status=CREATED' },
    { name: 'GET /orders with an invalid query', url: '/orders?limit=0' },
    { name: 'GET /orders/:id', url: '/orders/1' },
    { name: 'GET /orders/:id with an invalid id', url: '/orders/0' },
    { name: 'GET /orders/:id/history', url: '/orders/1/history' },
  ])('answers $name without a key by 401 UNAUTHORIZED', async ({ url }) => {
    await insertOrder(anna, 'CREATED', 1000);

    const response = await get(url, {});

    expectProblem(response, 401, 'UNAUTHORIZED');
  });
});
