import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import {
  INT4_MAX,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_ORDER_ITEMS,
  MAX_ORDER_QUANTITY,
  OrderCreatedPayload,
  OrderDto,
} from '@orders/contracts';
import {
  ANNA,
  BORIS,
  JSON_CONTENT,
  JSON_CONTENT_TYPE,
  UUID_V4,
  expectUnauthorizedProblem,
  issuePathsOf,
  truncateAll,
  bodyOf,
  expectProblem,
} from '@orders/core/testing';
import { bearerAuthorization, registerUser } from '../../../testing/auth/index.ts';
import type { AuthedUser, OrderWriteCounts } from '../../../testing/types.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';
import { BEARER_CHALLENGE } from '../../../auth/authenticate/index.ts';
import type { OrderItemRequest } from '@orders/core';

const KEY = 'order-key-1';

const testApp = buildTestApp();
const { app, prisma, rawLines } = testApp;

const HALF_MAX_QUANTITY = MAX_ORDER_QUANTITY / 2;

let user: AuthedUser;
let ticketA: number;
let ticketB: number;

function present(response: LightMyRequestResponse | undefined): LightMyRequestResponse {
  if (response === undefined) {
    throw new Error('expected two responses');
  }
  return response;
}

interface PostOptions {
  readonly token?: string | null;
  readonly key?: string | null;
  readonly payload?: string;
  readonly requestId?: string;
}

async function postOrder(
  items: readonly OrderItemRequest[],
  options: PostOptions = {},
): Promise<LightMyRequestResponse> {
  return postRaw({ ...options, payload: options.payload ?? JSON.stringify({ items }) });
}

async function postRaw(options: PostOptions): Promise<LightMyRequestResponse> {
  const token = options.token === undefined ? user.accessToken : options.token;
  const key = options.key === undefined ? KEY : options.key;
  const headers: Record<string, string> = {};
  if (options.payload !== undefined) {
    headers['content-type'] = JSON_CONTENT_TYPE;
  }
  if (token !== null) {
    headers.authorization = bearerAuthorization(token);
  }
  if (key !== null) {
    headers['idempotency-key'] = key;
  }
  if (options.requestId !== undefined) {
    headers['x-request-id'] = options.requestId;
  }
  return app.inject({ method: 'POST', url: '/orders', headers, payload: options.payload });
}

async function snapshot(): Promise<OrderWriteCounts> {
  return {
    orders: await prisma.order.count(),
    items: await prisma.orderItem.count(),
    history: await prisma.orderStatusHistory.count(),
    events: await prisma.outboxEvent.count(),
  };
}

const NOTHING: OrderWriteCounts = { orders: 0, items: 0, history: 0, events: 0 };
const NO_ITEMS: OrderItemRequest[] = [];

async function createProduct(name: string, priceMinor: number): Promise<number> {
  return (await prisma.product.create({ data: { name, priceMinor } })).id;
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  rawLines.length = 0;
  user = await registerUser(app, prisma, ANNA.email);
  ticketA = await createProduct('Ticket A', 150000);
  ticketB = await createProduct('Ticket B', 2500);
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /orders: creation', () => {
  it('answers 201 with the full OrderDto and persists order, items, history and one order.created event', async () => {
    const response = await postOrder([
      { productId: ticketB, quantity: 3 },
      { productId: ticketA, quantity: 2 },
    ]);

    expect(response.statusCode).toBe(201);
    expect(response.headers['content-type']).toMatch(JSON_CONTENT);
    const body = OrderDto.parse(bodyOf(response));
    const order = await prisma.order.findFirstOrThrow({});
    const expectedItems = [
      { productId: ticketA, quantity: 2, unitPriceMinor: 150000 },
      { productId: ticketB, quantity: 3, unitPriceMinor: 2500 },
    ].toSorted((a, b) => a.productId - b.productId);
    expect(body).toEqual({
      id: order.id,
      userId: user.id,
      status: 'CREATED',
      createdAt: order.createdAt.toISOString(),
      items: expectedItems,
      totalMinor: 2 * 150000 + 3 * 2500,
    });
    expect(order.idempotencyKey).toBe(KEY);
    expect(order.userId).toBe(user.id);
    const items = await prisma.orderItem.findMany({
      where: { orderId: order.id },
      orderBy: { productId: 'asc' },
      select: { productId: true, quantity: true, unitPriceMinor: true },
    });
    expect(items).toEqual(expectedItems);
    const history = await prisma.orderStatusHistory.findMany({
      select: { orderId: true, fromStatus: true, toStatus: true },
    });
    expect(history).toEqual([{ orderId: order.id, fromStatus: null, toStatus: 'CREATED' }]);
    const events = await prisma.outboxEvent.findMany({});
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('order.created');
    expect(OrderCreatedPayload.parse(events[0]?.payload)).toEqual({
      orderId: order.id,
      userId: user.id,
      totalMinor: 2 * 150000 + 3 * 2500,
      items: expectedItems,
    });
  });

  it('uses prices from the database, not from the client (extra body fields are ignored)', async () => {
    const response = await postRaw({
      payload: JSON.stringify({
        items: [{ productId: ticketA, quantity: 1, unitPriceMinor: 1, extra: true }],
        totalMinor: 1,
        userId: 999999,
      }),
    });

    expect(response.statusCode).toBe(201);
    const order = await prisma.order.findFirstOrThrow({});
    expect(OrderDto.parse(bodyOf(response))).toEqual({
      id: order.id,
      userId: user.id,
      status: 'CREATED',
      createdAt: order.createdAt.toISOString(),
      items: [{ productId: ticketA, quantity: 1, unitPriceMinor: 150000 }],
      totalMinor: 150000,
    });
    expect(order.userId).toBe(user.id);
  });

  it('merges a repeated productId into one item with the summed quantity', async () => {
    const response = await postOrder([
      { productId: ticketA, quantity: 2 },
      { productId: ticketA, quantity: 3 },
    ]);

    expect(response.statusCode).toBe(201);
    expect(OrderDto.parse(bodyOf(response)).items).toEqual([
      { productId: ticketA, quantity: 5, unitPriceMinor: 150000 },
    ]);
    expect(await prisma.orderItem.findMany({ select: { productId: true, quantity: true } })).toEqual([
      { productId: ticketA, quantity: 5 },
    ]);
  });
});

describe('POST /orders: request id on the order.created event', () => {
  async function storedRequestIds(): Promise<(string | null)[]> {
    const events = await prisma.outboxEvent.findMany({ select: { requestId: true } });
    return events.map(({ requestId }) => requestId);
  }

  it('stores the x-request-id the client sent on the outbox row', async () => {
    const response = await postOrder([{ productId: ticketA, quantity: 1 }], { requestId: 'order-req-1' });

    expect(response.statusCode).toBe(201);
    expect(response.headers['x-request-id']).toBe('order-req-1');
    expect(await storedRequestIds()).toEqual(['order-req-1']);
  });

  it('stores the generated id, the one echoed in the response, when the client sent none', async () => {
    const response = await postOrder([{ productId: ticketA, quantity: 1 }]);

    const echoed = response.headers['x-request-id'];
    expect(echoed).toMatch(UUID_V4);
    expect(await storedRequestIds()).toEqual([echoed]);
  });

  it('stores the generated id, never an invalid incoming one', async () => {
    const invalidIncomingId = 'bad id/with space';

    const response = await postOrder([{ productId: ticketA, quantity: 1 }], { requestId: invalidIncomingId });

    const echoed = response.headers['x-request-id'];
    expect(echoed).toMatch(UUID_V4);
    expect(await storedRequestIds()).toEqual([echoed]);
  });

  it('a replay under another request id writes no event and leaves the first id on the stored one', async () => {
    const items = [{ productId: ticketA, quantity: 1 }];
    await postOrder(items, { requestId: 'first-attempt' });

    const replay = await postOrder(items, { requestId: 'retry-attempt' });

    expect(replay.statusCode).toBe(200);
    expect(await storedRequestIds()).toEqual(['first-attempt']);
  });
});

describe('POST /orders: idempotency', () => {
  it('replays the same key and body with 200 and an identical body, adding no rows', async () => {
    const items = [{ productId: ticketA, quantity: 2 }];
    const first = await postOrder(items);
    const before = await snapshot();

    const second = await postOrder(items);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(bodyOf(second)).toEqual(bodyOf(first));
    expect(OrderDto.parse(bodyOf(second))).toEqual(OrderDto.parse(bodyOf(first)));
    expect(before).toEqual({ orders: 1, items: 1, history: 1, events: 1 });
    expect(await snapshot()).toEqual(before);
  });

  it('answers 409 IDEMPOTENCY_CONFLICT for the same key with other items and keeps the original order', async () => {
    const first = await postOrder([{ productId: ticketA, quantity: 2 }]);
    const before = await snapshot();
    const originalItems = await prisma.orderItem.findMany({ select: { productId: true, quantity: true } });

    const second = await postOrder([{ productId: ticketA, quantity: 3 }]);

    expect(first.statusCode).toBe(201);
    expectProblem(second, 409, 'IDEMPOTENCY_CONFLICT');
    expect(await snapshot()).toEqual(before);
    expect(await prisma.orderItem.findMany({ select: { productId: true, quantity: true } })).toEqual(originalItems);
  });

  it('scopes the key per user: another user with the same key gets a new order with 201', async () => {
    const other = await registerUser(app, prisma, BORIS.email);
    const items = [{ productId: ticketA, quantity: 1 }];
    const first = await postOrder(items);

    const second = await postOrder(items, { token: other.accessToken });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const firstDto = OrderDto.parse(bodyOf(first));
    const secondDto = OrderDto.parse(bodyOf(second));
    const secondRow = await prisma.order.findFirstOrThrow({ where: { userId: other.id } });
    expect(secondDto).toEqual({
      id: secondRow.id,
      userId: other.id,
      status: 'CREATED',
      createdAt: secondRow.createdAt.toISOString(),
      items: [{ productId: ticketA, quantity: 1, unitPriceMinor: 150000 }],
      totalMinor: 150000,
    });
    expect(secondDto.id).not.toBe(firstDto.id);
    const firstRow = await prisma.order.findFirstOrThrow({ where: { userId: user.id } });
    expect(firstDto).toEqual({
      id: firstRow.id,
      userId: user.id,
      status: 'CREATED',
      createdAt: firstRow.createdAt.toISOString(),
      items: [{ productId: ticketA, quantity: 1, unitPriceMinor: 150000 }],
      totalMinor: 150000,
    });
    expect(await prisma.order.count()).toBe(2);
    expect(await prisma.order.count({ where: { userId: user.id } })).toBe(1);
  });

  it('creates exactly one order for 5 concurrent requests with the same key and body', async () => {
    const items = [{ productId: ticketA, quantity: 2 }];

    const responses = await Promise.all(Array.from({ length: 5 }, () => postOrder(items)));

    expect(responses.map((r) => r.statusCode).toSorted((a, b) => a - b)).toEqual([200, 200, 200, 200, 201]);
    const bodies = responses.map((r) => OrderDto.parse(bodyOf(r)));
    for (const body of bodies) {
      expect(body).toEqual(bodies[0]);
    }
    expect(await snapshot()).toEqual({ orders: 1, items: 1, history: 1, events: 1 });
    const stored = await prisma.order.findFirstOrThrow({ include: { items: { orderBy: { productId: 'asc' } } } });
    expect(bodies[0]).toEqual({
      id: stored.id,
      userId: user.id,
      status: 'CREATED',
      createdAt: stored.createdAt.toISOString(),
      items: stored.items.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unitPriceMinor: i.unitPriceMinor,
      })),
      totalMinor: 300000,
    });
  });

  it('answers [201, 409] for two concurrent requests with one key and different bodies', async () => {
    const responses = await Promise.all([
      postOrder([{ productId: ticketA, quantity: 1 }]),
      postOrder([{ productId: ticketB, quantity: 1 }]),
    ]);

    const [winner, loser] = responses.toSorted((a, b) => a.statusCode - b.statusCode);
    expect(winner?.statusCode).toBe(201);
    expectProblem(present(loser), 409, 'IDEMPOTENCY_CONFLICT');
    expect(await snapshot()).toEqual({ orders: 1, items: 1, history: 1, events: 1 });
    const stored = await prisma.order.findFirstOrThrow({ include: { items: true } });
    expect(OrderDto.parse(bodyOf(present(winner)))).toEqual({
      id: stored.id,
      userId: user.id,
      status: 'CREATED',
      createdAt: stored.createdAt.toISOString(),
      items: stored.items.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unitPriceMinor: i.unitPriceMinor,
      })),
      totalMinor: stored.items.reduce((sum, i) => sum + i.quantity * i.unitPriceMinor, 0),
    });
  });
});

describe('POST /orders: domain failures', () => {
  it('answers 422 UNKNOWN_PRODUCTS listing exactly the missing ids and writes nothing', async () => {
    const missingA = ticketB + 1000;
    const missingB = ticketB + 2000;

    const response = await postOrder([
      { productId: ticketA, quantity: 1 },
      { productId: missingA, quantity: 1 },
      { productId: missingB, quantity: 1 },
    ]);

    const problem = expectProblem(response, 422, 'UNKNOWN_PRODUCTS');
    expect(problem.details).toEqual({ productIds: [missingA, missingB] });
    expect(await snapshot()).toEqual(NOTHING);
  });

  it('answers 401 UNAUTHORIZED from the auth hook when the user was deleted after the token was issued', async () => {
    await prisma.refreshToken.deleteMany({});
    await prisma.user.delete({ where: { id: user.id } });

    const response = await postOrder([{ productId: ticketA, quantity: 1 }]);

    expectUnauthorizedProblem(response, { url: '/orders', challenge: BEARER_CHALLENGE });
    expect(await snapshot()).toEqual(NOTHING);
  });
});

describe('POST /orders: authentication runs before validation', () => {
  it.each([
    { name: 'no Authorization header', token: null },
    { name: 'garbage token', token: 'x' },
  ])('answers 401 even with an invalid body and no key: $name', async ({ token }) => {
    const response = await postRaw({ token, key: null, payload: JSON.stringify({ items: [] }) });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(await snapshot()).toEqual(NOTHING);
  });
});

describe('POST /orders: body validation', () => {
  const item = (quantity: number): OrderItemRequest => ({ productId: 1, quantity });

  it.each([
    { name: '1 item', count: 1 },
    { name: '50 items', count: MAX_ORDER_ITEMS },
  ])('accepts $name (boundary)', async ({ count }) => {
    const items = Array.from({ length: count }, () => ({ productId: ticketA, quantity: 1 }));

    const response = await postOrder(items);

    expect(response.statusCode).toBe(201);
  });

  it('accepts 50 distinct products as 50 order items', async () => {
    const ids = [ticketA, ticketB];
    const bulkCount = MAX_ORDER_ITEMS - ids.length;
    for (let i = 0; i < bulkCount; i += 1) {
      ids.push(await createProduct(`Bulk ${i}`, 100));
    }

    const response = await postOrder(ids.map((productId) => ({ productId, quantity: 1 })));

    expect(response.statusCode).toBe(201);
    expect(OrderDto.parse(bodyOf(response)).items).toHaveLength(MAX_ORDER_ITEMS);
    expect(await prisma.orderItem.count()).toBe(MAX_ORDER_ITEMS);
  });

  it.each([
    { name: '0 items', items: NO_ITEMS, path: ['items'] },
    { name: '51 items', items: Array.from({ length: MAX_ORDER_ITEMS + 1 }, () => item(1)), path: ['items'] },
    { name: 'quantity 0', items: [item(0)], path: ['items', 0, 'quantity'] },
    { name: 'quantity 10001', items: [item(MAX_ORDER_QUANTITY + 1)], path: ['items', 0, 'quantity'] },
    { name: 'productId 0', items: [{ productId: 0, quantity: 1 }], path: ['items', 0, 'productId'] },
    {
      name: 'productId 2147483648',
      items: [{ productId: INT4_MAX + 1, quantity: 1 }],
      path: ['items', 0, 'productId'],
    },
    { name: 'quantity 1.5', items: [{ productId: 1, quantity: 1.5 }], path: ['items', 0, 'quantity'] },
    { name: 'quantity -1', items: [item(-1)], path: ['items', 0, 'quantity'] },
  ])('rejects $name with 400 VALIDATION_FAILED and writes nothing', async ({ items, path }) => {
    const response = await postOrder(items);

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePathsOf(problem)).toEqual([path]);
    expect(await snapshot()).toEqual(NOTHING);
  });

  it.each([
    { name: 'quantity 1', quantity: 1 },
    { name: 'quantity 10000', quantity: MAX_ORDER_QUANTITY },
  ])('accepts $name (boundary)', async ({ quantity }) => {
    const response = await postOrder([{ productId: ticketA, quantity }]);

    expect(response.statusCode).toBe(201);
    expect(OrderDto.parse(bodyOf(response)).totalMinor).toBe(150000 * quantity);
  });

  it('accepts 5000 + 5000 of one product (summed quantity 10000, boundary) as one merged item of 10000', async () => {
    const response = await postOrder([
      { productId: ticketA, quantity: HALF_MAX_QUANTITY },
      { productId: ticketA, quantity: HALF_MAX_QUANTITY },
    ]);

    expect(response.statusCode).toBe(201);
    const order = OrderDto.parse(bodyOf(response));
    expect(order.items).toEqual([{ productId: ticketA, quantity: MAX_ORDER_QUANTITY, unitPriceMinor: 150000 }]);
    expect(order.totalMinor).toBe(150000 * MAX_ORDER_QUANTITY);
    expect(await prisma.orderItem.findMany({ select: { productId: true, quantity: true } })).toEqual([
      { productId: ticketA, quantity: MAX_ORDER_QUANTITY },
    ]);
  });

  it.each([
    {
      name: '5000 + 5001 of one product (sum 10001)',
      items: [{ quantity: HALF_MAX_QUANTITY }, { quantity: HALF_MAX_QUANTITY + 1 }],
    },
    {
      name: '50 lines x 10000 of one product (sum 500000)',
      items: Array.from({ length: MAX_ORDER_ITEMS }, () => ({ quantity: MAX_ORDER_QUANTITY })),
    },
  ])('rejects $name with 400 VALIDATION_FAILED at ["items"] and writes nothing', async ({ items }) => {
    const response = await postOrder(items.map(({ quantity }) => ({ productId: ticketA, quantity })));

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePathsOf(problem)).toEqual([['items']]);
    expect(await snapshot()).toEqual(NOTHING);
  });

  it('accepts the largest productId (int4 max) as valid input and answers 422 UNKNOWN_PRODUCTS', async () => {
    const response = await postOrder([{ productId: INT4_MAX, quantity: 1 }]);

    const problem = expectProblem(response, 422, 'UNKNOWN_PRODUCTS');
    expect(problem.details).toEqual({ productIds: [INT4_MAX] });
    expect(await snapshot()).toEqual(NOTHING);
  });

  it('rejects a request without a body with 400 VALIDATION_FAILED and writes nothing', async () => {
    const response = await postRaw({});

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePathsOf(problem)).toEqual([[]]);
    expect(await snapshot()).toEqual(NOTHING);
  });
});

describe('POST /orders: Idempotency-Key header', () => {
  const items = (): OrderItemRequest[] => [{ productId: ticketA, quantity: 1 }];

  it.each([
    { name: 'missing', key: null },
    { name: 'empty', key: '' },
    { name: '201 characters', key: 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1) },
    { name: 'with a space', key: 'a b' },
    // Non-ASCII on purpose: the key allows printable ASCII only.
    { name: 'non-ASCII', key: 'ключ' },
  ])('rejects a $name key with 400 at path ["idempotency-key"] and writes nothing', async ({ key }) => {
    const response = await postOrder(items(), { key });

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePathsOf(problem)).toEqual([['idempotency-key']]);
    expect(await snapshot()).toEqual(NOTHING);
  });

  it('reports only the header issue when both the key and the body are invalid (valid token)', async () => {
    const response = await postRaw({ key: '', payload: JSON.stringify({ items: [] }) });

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePathsOf(problem)).toEqual([['idempotency-key']]);
    expect(await snapshot()).toEqual(NOTHING);
  });

  it('accepts a 200-character key (boundary) and stores it', async () => {
    const key = 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH);

    const response = await postOrder(items(), { key });

    expect(response.statusCode).toBe(201);
    expect((await prisma.order.findFirstOrThrow({})).idempotencyKey).toBe(key);
  });
});
