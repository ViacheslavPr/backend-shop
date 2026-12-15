import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { changeOrderStatus, encodeCursor, updateProductPrice } from '@orders/core';
import {
  DEFAULT_PAGE_LIMIT,
  INT4_MAX,
  MAX_PAGE_LIMIT,
  OrderDto,
  OrderStatusHistoryEntryDto,
  page,
} from '@orders/contracts';
import type { ProblemDetails } from '@orders/contracts';
import { ANNA, BORIS, JSON_CONTENT_TYPE, testServiceDeps, truncateAll, expectProblem } from '@orders/core/testing';
import { bearerAuthorization, registerUser } from '../../../testing/auth/index.ts';
import type { AuthedUser } from '../../../testing/types.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';
import { BEARER_CHALLENGE } from '../../../auth/authenticate/index.ts';

const BASE_TIME = Date.parse('2026-01-01T00:00:00.000Z');

const testApp = buildTestApp();
const { app, prisma, rawLines } = testApp;

const OrderPage = page(OrderDto);
const HistoryList = z.array(OrderStatusHistoryEntryDto);

let user: AuthedUser;
let other: AuthedUser;
let ticket: number;
let keySeq = 0;

function withoutVolatile(problem: ProblemDetails): Omit<ProblemDetails, 'requestId' | 'instance'> {
  const { requestId: _requestId, instance: _instance, ...rest } = problem;
  return rest;
}

async function get(url: string, token: string | null = user.accessToken): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'GET',
    url,
    headers: token === null ? {} : { authorization: bearerAuthorization(token) },
  });
}

// Creates an order through the API; created_at keeps the database's microsecond timestamp.
async function postOrder(owner: AuthedUser): Promise<number> {
  keySeq += 1;
  const response = await app.inject({
    method: 'POST',
    url: '/orders',
    headers: {
      authorization: bearerAuthorization(owner.accessToken),
      'idempotency-key': `read-key-${keySeq}`,
      'content-type': JSON_CONTENT_TYPE,
    },
    payload: JSON.stringify({ items: [{ productId: ticket, quantity: 1 }] }),
  });
  expect(response.statusCode).toBe(201);
  return OrderDto.parse(response.json()).id;
}

// Creates an order through the API, then pins created_at (ms precision) so ordering is deterministic.
async function placeOrder(owner: AuthedUser, createdAtOffsetMs: number): Promise<number> {
  const id = await postOrder(owner);
  await prisma.order.update({ where: { id }, data: { createdAt: new Date(BASE_TIME + createdAtOffsetMs) } });
  return id;
}

async function listPage(query: string, token: string | null = user.accessToken): Promise<z.infer<typeof OrderPage>> {
  const response = await get(`/orders${query}`, token);
  expect(response.statusCode).toBe(200);
  return OrderPage.parse(response.json());
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  rawLines.length = 0;
  keySeq = 0;
  user = await registerUser(app, prisma, ANNA.email);
  other = await registerUser(app, prisma, BORIS.email);
  ticket = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: 1000 } })).id;
});

afterAll(async () => {
  await testApp.close();
});

describe('GET /orders: pages', () => {
  it('answers an empty page for a user without orders', async () => {
    const response = await get('/orders');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [], nextCursor: null });
  });

  it('returns the 2 newest of 3 with a cursor, then the last one with null; other users are excluded', async () => {
    const oldest = await placeOrder(user, 1000);
    const middle = await placeOrder(user, 2000);
    const newest = await placeOrder(user, 3000);
    await placeOrder(other, 4000);

    const first = await listPage('?limit=2');
    const second = await listPage(`?limit=2&cursor=${first.nextCursor}`);

    expect(first.items.map((order) => order.id)).toEqual([newest, middle]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.items.every((order) => order.userId === user.id)).toBe(true);
    expect(second.items.map((order) => order.id)).toEqual([oldest]);
    expect(second.nextCursor).toBeNull();
  });

  it('serialises each item as the full OrderDto', async () => {
    const id = await placeOrder(user, 1000);
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });

    const result = await listPage('');

    expect(result).toEqual({
      items: [
        {
          id,
          userId: user.id,
          status: 'CREATED',
          createdAt: row.createdAt.toISOString(),
          items: [{ productId: ticket, quantity: 1, unitPriceMinor: 1000 }],
          totalMinor: 1000,
        },
      ],
      nextCursor: null,
    });
  });

  it('walks 9 orders created back to back (microsecond created_at) by 2 without duplicates or gaps', async () => {
    const ids: number[] = [];
    for (let index = 0; index < 9; index += 1) {
      ids.push(await postOrder(user));
    }

    const walked: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor === null ? '?limit=2' : `?limit=2&cursor=${cursor}`;
      const result = await listPage(query);
      walked.push(...result.items.map((order) => order.id));
      cursor = result.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(walked).toEqual(ids.toReversed());
    expect(pages).toBe(5);
  });

  it('walks 7 orders by 3 without duplicates or gaps, in created_at DESC order', async () => {
    const ids: number[] = [];
    for (let index = 0; index < 7; index += 1) {
      ids.push(await placeOrder(user, index * 1000));
    }

    const walked: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor === null ? '?limit=3' : `?limit=3&cursor=${cursor}`;
      const result = await listPage(query);
      walked.push(...result.items.map((order) => order.id));
      cursor = result.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(walked).toEqual(ids.toReversed());
    expect(pages).toBe(3);
  });

  it('breaks equal created_at ties by id descending and walks them one by one without loss', async () => {
    const ids: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      ids.push(await placeOrder(user, 5000));
    }

    const walked: number[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? '?limit=1' : `?limit=1&cursor=${cursor}`;
      const result = await listPage(query);
      walked.push(...result.items.map((order) => order.id));
      cursor = result.nextCursor;
    } while (cursor !== null);

    expect(walked).toEqual(ids.toSorted((a, b) => b - a));
  });

  it('does not return a next cursor when the count equals the limit exactly', async () => {
    await placeOrder(user, 1000);
    await placeOrder(user, 2000);

    const result = await listPage('?limit=2');

    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).toBeNull();
  });
});

describe('GET /orders: limit boundaries', () => {
  async function seed(count: number): Promise<void> {
    await prisma.$executeRaw`
      INSERT INTO orders (user_id, idempotency_key, request_hash, status, created_at, updated_at)
      SELECT ${user.id}, 'bulk-' || n, 'hash', 'CREATED', now(), now() FROM generate_series(1, ${count}::int) AS n`;
  }

  it('defaults to 20 items: 21 orders give 20 and a cursor', async () => {
    await seed(DEFAULT_PAGE_LIMIT + 1);

    const result = await listPage('');

    expect(result.items).toHaveLength(DEFAULT_PAGE_LIMIT);
    expect(result.nextCursor).toEqual(expect.any(String));
  });

  it('accepts limit=100 (last valid) and returns all 100 of 100 without a cursor', async () => {
    await seed(MAX_PAGE_LIMIT);

    const result = await listPage(`?limit=${String(MAX_PAGE_LIMIT)}`);

    expect(result.items).toHaveLength(MAX_PAGE_LIMIT);
    expect(result.nextCursor).toBeNull();
  });

  it('accepts limit=1 (first valid)', async () => {
    await seed(2);

    const result = await listPage('?limit=1');

    expect(result.items).toHaveLength(1);
    expect(result.nextCursor).toEqual(expect.any(String));
  });

  it.each([
    { name: '101', query: `?limit=${String(MAX_PAGE_LIMIT + 1)}` },
    { name: '0', query: '?limit=0' },
    { name: '05', query: '?limit=05' },
    { name: '1e1', query: '?limit=1e1' },
    { name: '0x10', query: '?limit=0x10' },
    { name: '-1', query: '?limit=-1' },
    { name: 'empty', query: '?limit=' },
    { name: 'repeated', query: '?limit=1&limit=2' },
  ])('rejects limit $name with 400 VALIDATION_FAILED', async ({ query }) => {
    await placeOrder(user, 1000);

    const response = await get(`/orders${query}`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
  });
});

describe('GET /orders: cursor', () => {
  it('rejects a non-cursor string with 400 INVALID_CURSOR', async () => {
    await placeOrder(user, 1000);

    const response = await get('/orders?cursor=zzz');

    expectProblem(response, 400, 'INVALID_CURSOR');
  });

  it('rejects an empty cursor with 400 VALIDATION_FAILED', async () => {
    const response = await get('/orders?cursor=');

    expectProblem(response, 400, 'VALIDATION_FAILED');
  });

  it.each([
    { name: 'valid base64url of non-JSON', cursor: Buffer.from('not json').toString('base64url') },
    { name: 'padded base64', cursor: Buffer.from('{"createdAt":"x","id":1}').toString('base64') },
    { name: 'id zero', cursor: encodeCursor({ createdAt: '2026-01-01T00:00:00.000000Z', id: 0 }) },
    { name: 'id above int4', cursor: encodeCursor({ createdAt: '2026-01-01T00:00:00.000000Z', id: INT4_MAX + 1 }) },
    { name: 'createdAt without microseconds', cursor: encodeCursor({ createdAt: '2026-01-01T00:00:00Z', id: 1 }) },
    { name: 'impossible date', cursor: encodeCursor({ createdAt: '2026-02-30T00:00:00.000000Z', id: 1 }) },
  ])('rejects a tampered cursor ($name) with 400 INVALID_CURSOR and leaves data untouched', async ({ cursor }) => {
    await placeOrder(user, 1000);
    const before = await prisma.order.count();

    const response = await get(`/orders?cursor=${encodeURIComponent(cursor)}`);

    expectProblem(response, 400, 'INVALID_CURSOR');
    expect(await prisma.order.count()).toBe(before);
  });

  it('accepts a cursor at id int4 max (last valid) and returns the older orders', async () => {
    const id = await placeOrder(user, 1000);

    const result = await listPage(
      `?cursor=${encodeCursor({ createdAt: '2026-01-01T00:00:01.000000Z', id: INT4_MAX })}`,
    );

    expect(result.items.map((order) => order.id)).toEqual([id]);
  });

  it('never leaks another user orders through a cursor built from their position', async () => {
    const mine = await placeOrder(user, 1000);
    const foreign = await placeOrder(other, 3000);

    const result = await listPage(
      `?cursor=${encodeCursor({ createdAt: '2026-01-01T00:00:04.000000Z', id: foreign + 1 })}`,
    );

    expect(result.items.map((order) => order.id)).toEqual([mine]);
  });
});

describe('GET /orders/:id', () => {
  it('returns the full OrderDto of an own order', async () => {
    const id = await placeOrder(user, 1000);
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });

    const response = await get(`/orders/${id}`);

    expect(response.statusCode).toBe(200);
    expect(OrderDto.parse(response.json())).toEqual({
      id,
      userId: user.id,
      status: 'CREATED',
      createdAt: row.createdAt.toISOString(),
      items: [{ productId: ticket, quantity: 1, unitPriceMinor: 1000 }],
      totalMinor: 1000,
    });
  });

  it('keeps the price at the time of ordering after the product price changes', async () => {
    const id = await placeOrder(user, 1000);
    await updateProductPrice(testServiceDeps, { productId: ticket, priceMinor: 9999 });

    const response = await get(`/orders/${id}`);

    expect(OrderDto.parse(response.json())).toMatchObject({
      items: [{ productId: ticket, quantity: 1, unitPriceMinor: 1000 }],
      totalMinor: 1000,
    });
  });

  it('answers 404 for another user order, with a body identical to a missing order', async () => {
    const foreign = await placeOrder(other, 1000);
    const missing = foreign + 1000;

    const foreignResponse = await get(`/orders/${foreign}`);
    const missingResponse = await get(`/orders/${missing}`);

    const foreignProblem = expectProblem(foreignResponse, 404, 'NOT_FOUND');
    const missingProblem = expectProblem(missingResponse, 404, 'NOT_FOUND');
    expect(foreignProblem.details).toEqual({ entity: 'order' });
    expect(withoutVolatile(foreignProblem)).toEqual(withoutVolatile(missingProblem));
  });

  it.each([
    { name: '0', id: '0' },
    { name: '01', id: '01' },
    { name: '-1', id: '-1' },
    { name: 'abc', id: 'abc' },
    { name: 'int4 max + 1', id: String(INT4_MAX + 1) },
  ])('rejects id $name with 400 VALIDATION_FAILED', async ({ id }) => {
    const response = await get(`/orders/${id}`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
  });

  it('accepts int4 max (last valid id) and answers 404 for it', async () => {
    const response = await get(`/orders/${INT4_MAX}`);

    expectProblem(response, 404, 'NOT_FOUND');
  });
});

describe('GET /orders/:id/history', () => {
  it('returns one CREATED entry for a new order', async () => {
    const id = await placeOrder(user, 1000);
    const row = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: id } });

    const response = await get(`/orders/${id}/history`);

    expect(response.statusCode).toBe(200);
    expect(HistoryList.parse(response.json())).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: row.changedAt.toISOString() },
    ]);
  });

  it('returns entries in order after a status change, with changedAt equal to the database values', async () => {
    const id = await placeOrder(user, 1000);
    await changeOrderStatus(testServiceDeps, { orderId: id, toStatus: 'CONFIRMED' });
    const rows = await prisma.orderStatusHistory.findMany({
      where: { orderId: id },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
    });

    const response = await get(`/orders/${id}/history`);

    expect(HistoryList.parse(response.json())).toEqual([
      { fromStatus: null, toStatus: 'CREATED', changedAt: rows[0]?.changedAt.toISOString() },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: rows[1]?.changedAt.toISOString() },
    ]);
    expect(rows).toHaveLength(2);
  });

  it('answers 404 for another user order, identical to a missing one', async () => {
    const foreign = await placeOrder(other, 1000);

    const foreignResponse = await get(`/orders/${foreign}/history`);
    const missingResponse = await get(`/orders/${foreign + 1000}/history`);

    const foreignProblem = expectProblem(foreignResponse, 404, 'NOT_FOUND');
    const missingProblem = expectProblem(missingResponse, 404, 'NOT_FOUND');
    expect(foreignProblem.details).toEqual({ entity: 'order' });
    expect(withoutVolatile(foreignProblem)).toEqual(withoutVolatile(missingProblem));
  });

  it.each([{ id: '0' }, { id: String(INT4_MAX + 1) }])('rejects id $id with 400 VALIDATION_FAILED', async ({ id }) => {
    const response = await get(`/orders/${id}/history`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
  });
});

describe('read routes: authentication and logging', () => {
  it.each([{ url: '/orders' }, { url: '/orders/1' }, { url: '/orders/1/history' }])(
    'answers 401 UNAUTHORIZED with www-authenticate for GET $url without a token',
    async ({ url }) => {
      const response = await get(url, null);

      expectProblem(response, 401, 'UNAUTHORIZED');
      expect(response.headers['www-authenticate']).toBe(BEARER_CHALLENGE);
    },
  );

  it.each([{ url: '/orders/0' }, { url: '/orders?limit=0' }, { url: '/orders/0/history' }])(
    'answers 401 (not 400) for GET $url without a token: authentication runs before validation',
    async ({ url }) => {
      const response = await get(url, null);

      expectProblem(response, 401, 'UNAUTHORIZED');
    },
  );

  it.each([{ url: '/orders/0' }, { url: '/orders?limit=0' }])(
    'answers 400 VALIDATION_FAILED for GET $url with a valid token (counterpart of the 401 case)',
    async ({ url }) => {
      const response = await get(url);

      expectProblem(response, 400, 'VALIDATION_FAILED');
    },
  );

  it('does not write the Bearer token to the log on GET /orders', async () => {
    rawLines.length = 0;

    const response = await get('/orders');

    expect(response.statusCode).toBe(200);
    expect(rawLines.length).toBeGreaterThan(0);
    expect(rawLines.join('')).not.toContain(user.accessToken);
  });
});
