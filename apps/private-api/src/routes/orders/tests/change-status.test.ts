import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { API_KEY_HEADER, INT4_MAX, OrderDto, OrderStatus, OrderStatusChangedPayload, OrderStatusHistoryEntryDto, ProblemDetails } from '@orders/contracts';
import { MS_PER_SECOND } from '@orders/core';
import { truncateAll } from '@orders/core/testing';
import { bodyOf, expectProblem } from '@orders/core/testing';
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

const testApp = buildTestApp();
const { app, prisma } = testApp;

const HistoryList = z.array(OrderStatusHistoryEntryDto);
const IssuePaths = z.object({ issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) })) });
const TransitionDetails = z.object({ from: OrderStatus, to: OrderStatus });

interface Step {
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
}

// History an order in each status already has, so fixtures obey the "history mirrors status" invariant.
const PRIOR_STEPS: Readonly<Record<OrderStatus, readonly Step[]>> = {
  CREATED: [{ fromStatus: null, toStatus: 'CREATED' }],
  CONFIRMED: [
    { fromStatus: null, toStatus: 'CREATED' },
    { fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
  ],
  SHIPPED: [
    { fromStatus: null, toStatus: 'CREATED' },
    { fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
    { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED' },
  ],
};

let anna = 0;
let boris = 0;
let ticket = 0;
let keySeq = 0;

async function insertOrder(userId: number, status: OrderStatus): Promise<number> {
  keySeq += 1;
  const created = await prisma.order.create({
    data: {
      userId,
      idempotencyKey: `change-status-${keySeq}`,
      requestHash: `hash-${keySeq}`,
      status,
      createdAt: CREATED_AT,
      items: { create: [{ productId: ticket, quantity: 2, unitPriceMinor: 1500 }] },
      statusHistory: {
        create: PRIOR_STEPS[status].map((step, index) => ({ ...step, changedAt: new Date(CREATED_AT.getTime() + index * MS_PER_SECOND) })),
      },
    },
    select: { id: true },
  });
  return created.id;
}

async function changeStatus(id: string | number, payload: unknown): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: `/orders/${id}/status`,
    headers: { [API_KEY_HEADER]: TEST_API_KEY, 'content-type': 'application/json' },
    payload: JSON.stringify(payload),
  });
}

async function get(url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: { [API_KEY_HEADER]: TEST_API_KEY } });
}

function issuePaths(response: LightMyRequestResponse): (string | number)[][] {
  const problem = ProblemDetails.parse(bodyOf(response));
  return IssuePaths.parse(problem.details).issues.map((issue) => issue.path);
}

async function dbState(): Promise<{
  orders: { id: number; status: OrderStatus; updatedAt: Date }[];
  history: { orderId: number; fromStatus: OrderStatus | null; toStatus: OrderStatus; changedAt: Date }[];
  outbox: { type: string; payload: unknown; processedAt: Date | null }[];
}> {
  return {
    orders: await prisma.order.findMany({ orderBy: { id: 'asc' }, select: { id: true, status: true, updatedAt: true } }),
    history: await prisma.orderStatusHistory.findMany({
      orderBy: [{ orderId: 'asc' }, { changedAt: 'asc' }, { id: 'asc' }],
      select: { orderId: true, fromStatus: true, toStatus: true, changedAt: true },
    }),
    outbox: await prisma.outboxEvent.findMany({
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: { type: true, payload: true, processedAt: true },
    }),
  };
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
  ticket = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: 1500 } })).id;
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /orders/:id/status: allowed transitions', () => {
  it('moves CREATED to CONFIRMED: full OrderDto, status and history in the DB, one order.status_changed event', async () => {
    const id = await insertOrder(boris, 'CREATED');
    const other = await insertOrder(anna, 'CREATED');
    const otherBefore = await prisma.order.findUniqueOrThrow({ where: { id: other } });

    const response = await changeStatus(id, { toStatus: 'CONFIRMED' });

    expect(response.statusCode).toBe(200);
    expect(OrderDto.parse(bodyOf(response))).toEqual({
      id,
      userId: boris,
      status: 'CONFIRMED',
      createdAt: CREATED_AT.toISOString(),
      items: [{ productId: ticket, quantity: 2, unitPriceMinor: 1500 }],
      totalMinor: 3000,
    });
    const state = await dbState();
    expect(state.orders.map(({ id: orderId, status }) => ({ id: orderId, status }))).toEqual([
      { id, status: 'CONFIRMED' },
      { id: other, status: 'CREATED' },
    ]);
    expect(state.history.map(({ orderId, fromStatus, toStatus }) => ({ orderId, fromStatus, toStatus }))).toEqual([
      { orderId: id, fromStatus: null, toStatus: 'CREATED' },
      { orderId: id, fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
      { orderId: other, fromStatus: null, toStatus: 'CREATED' },
    ]);
    expect(state.outbox.map(({ type, payload, processedAt }) => ({ type, payload, processedAt }))).toEqual([
      {
        type: 'order.status_changed',
        payload: { orderId: id, userId: boris, fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
        processedAt: null,
      },
    ]);
    expect(OrderStatusChangedPayload.parse(state.outbox[0]?.payload)).toEqual({
      orderId: id,
      userId: boris,
      fromStatus: 'CREATED',
      toStatus: 'CONFIRMED',
    });
    const otherAfter = await prisma.order.findUniqueOrThrow({ where: { id: other } });
    expect(otherAfter).toEqual(otherBefore);
  });

  it('then moves CONFIRMED to SHIPPED with a second event', async () => {
    const id = await insertOrder(anna, 'CREATED');
    await changeStatus(id, { toStatus: 'CONFIRMED' });

    const response = await changeStatus(id, { toStatus: 'SHIPPED' });

    expect(response.statusCode).toBe(200);
    expect(OrderDto.parse(bodyOf(response)).status).toBe('SHIPPED');
    const state = await dbState();
    expect(state.orders.map((order) => order.status)).toEqual(['SHIPPED']);
    expect(state.history.map(({ fromStatus, toStatus }) => ({ fromStatus, toStatus }))).toEqual([
      { fromStatus: null, toStatus: 'CREATED' },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
      { fromStatus: 'CONFIRMED', toStatus: 'SHIPPED' },
    ]);
    expect(state.outbox.map((event) => event.payload)).toEqual([
      { orderId: id, userId: anna, fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
      { orderId: id, userId: anna, fromStatus: 'CONFIRMED', toStatus: 'SHIPPED' },
    ]);
  });
});

describe('POST /orders/:id/status: forbidden transitions', () => {
  it.each([
    { from: 'CREATED', to: 'SHIPPED' },
    { from: 'CREATED', to: 'CREATED' },
    { from: 'CONFIRMED', to: 'CREATED' },
    { from: 'SHIPPED', to: 'CONFIRMED' },
    { from: 'SHIPPED', to: 'SHIPPED' },
  ] as const)('rejects $from -> $to with 409 INVALID_STATUS_TRANSITION and changes nothing', async ({ from, to }) => {
    const id = await insertOrder(anna, from);
    const before = await dbState();

    const response = await changeStatus(id, { toStatus: to });

    const problem = expectProblem(response, 409, 'INVALID_STATUS_TRANSITION');
    expect(problem.details).toEqual({ from, to });
    expect(TransitionDetails.parse(problem.details)).toEqual({ from, to });
    expect(await dbState()).toEqual(before);
    expect(before.outbox).toEqual([]);
  });
});

describe('POST /orders/:id/status: missing order and invalid input', () => {
  it('answers 404 NOT_FOUND with details { entity: "order" } and writes nothing', async () => {
    const id = await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await changeStatus(id + 1, { toStatus: 'CONFIRMED' });

    expect(expectProblem(response, 404, 'NOT_FOUND').details).toEqual({ entity: 'order' });
    expect(await dbState()).toEqual(before);
  });

  it('accepts int4 max (last valid id) and answers 404 for it', async () => {
    const response = await changeStatus(INT4_MAX, { toStatus: 'CONFIRMED' });

    expectProblem(response, 404, 'NOT_FOUND');
  });

  it.each([
    { name: '0', id: '0' },
    { name: 'int4 max + 1', id: String(INT4_MAX + 1) },
    { name: 'abc', id: 'abc' },
    { name: '-1', id: '-1' },
  ])('rejects id $name with 400 VALIDATION_FAILED at [id] and writes nothing', async ({ id }) => {
    await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await changeStatus(id, { toStatus: 'CONFIRMED' });

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['id']]);
    expect(await dbState()).toEqual(before);
  });

  it.each([
    { name: 'lowercase confirmed', payload: { toStatus: 'confirmed' } },
    { name: 'CANCELLED (not a status)', payload: { toStatus: 'CANCELLED' } },
    { name: 'missing toStatus', payload: {} },
    { name: 'null toStatus', payload: { toStatus: null } },
    { name: 'numeric toStatus', payload: { toStatus: 5 } },
  ])('rejects $name with 400 VALIDATION_FAILED at [toStatus] and changes nothing', async ({ payload }) => {
    const id = await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await changeStatus(id, payload);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['toStatus']]);
    expect(await dbState()).toEqual(before);
  });

  it('rejects a request without a body with 400 VALIDATION_FAILED and changes nothing', async () => {
    const id = await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await app.inject({ method: 'POST', url: `/orders/${id}/status`, headers: { [API_KEY_HEADER]: TEST_API_KEY } });

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([[]]);
    expect(await dbState()).toEqual(before);
  });

  it('rejects an array body with 400 VALIDATION_FAILED and changes nothing', async () => {
    const id = await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await changeStatus(id, []);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([[]]);
    expect(await dbState()).toEqual(before);
  });

  it('answers 401 (not 400) to an invalid body and id without a key and changes nothing', async () => {
    await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await app.inject({ method: 'POST', url: '/orders/0/status', payload: { toStatus: 'nope' } });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(await dbState()).toEqual(before);
  });

  it('answers 401 to a valid change without a key and changes nothing', async () => {
    const id = await insertOrder(anna, 'CREATED');
    const before = await dbState();

    const response = await app.inject({ method: 'POST', url: `/orders/${id}/status`, payload: { toStatus: 'CONFIRMED' } });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(await dbState()).toEqual(before);
  });
});

describe('POST /orders/:id/status: concurrency', () => {
  it('lets exactly one of two concurrent CREATED -> CONFIRMED win; the loser gets a 409 conflict code', async () => {
    const id = await insertOrder(boris, 'CREATED');

    const responses = await Promise.all([
      changeStatus(id, { toStatus: 'CONFIRMED' }),
      changeStatus(id, { toStatus: 'CONFIRMED' }),
    ]);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const loser = responses.filter((response) => response.statusCode === 409);
    const loserCodes = loser.map((response) => ProblemDetails.parse(bodyOf(response)).code);
    expect(['CONCURRENT_MODIFICATION', 'INVALID_STATUS_TRANSITION']).toContain(loserCodes[0]);
    const state = await dbState();
    expect(state.orders.map((order) => order.status)).toEqual(['CONFIRMED']);
    expect(state.history.map(({ fromStatus, toStatus }) => ({ fromStatus, toStatus }))).toEqual([
      { fromStatus: null, toStatus: 'CREATED' },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
    ]);
    expect(state.outbox.map((event) => event.payload)).toEqual([
      { orderId: id, userId: boris, fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
    ]);
  });
});

describe('POST /orders/:id/status: seam with the reads', () => {
  it('shows the new history entry and lists the order under the new status after a 200', async () => {
    const id = await insertOrder(anna, 'CREATED');

    const changed = await changeStatus(id, { toStatus: 'CONFIRMED' });
    const history = await get(`/orders/${id}/history`);
    const confirmed = await get('/orders?status=CONFIRMED');
    const created = await get('/orders?status=CREATED');

    expect(changed.statusCode).toBe(200);
    expect(HistoryList.parse(bodyOf(history)).map(({ fromStatus, toStatus }) => ({ fromStatus, toStatus }))).toEqual([
      { fromStatus: null, toStatus: 'CREATED' },
      { fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
    ]);
    expect(z.object({ items: z.array(OrderDto) }).parse(bodyOf(confirmed)).items.map((order) => order.id)).toEqual([id]);
    expect(z.object({ items: z.array(OrderDto) }).parse(bodyOf(created)).items).toEqual([]);
  });
});
