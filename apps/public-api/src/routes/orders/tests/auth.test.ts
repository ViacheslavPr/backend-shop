import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HTTPMethods, LightMyRequestResponse } from 'fastify';
import { INT4_MAX, OrderDto, ProblemDetails } from '@orders/contracts';
import { expectProblem, truncateAll } from '@orders/core/testing';
import { signAccessToken } from '../../../auth/access-token/index.ts';
import { registerUser } from '../../../testing/auth/index.ts';
import type { AuthedUser } from '../../../testing/auth/index.ts';
import { buildTestApp, TEST_JWT_SECRET, TEST_NOW } from '../../../testing/build-test-app/index.ts';

// Fastify's default bodyLimit is 1 MiB; this JSON body is one byte over it.
const ONE_MIB = 1_048_576;
const OVERSIZED_JSON = `{"items":"${'a'.repeat(ONE_MIB - '{"items":""}'.length + 1)}"}`;
const NEVER_EXISTED_USER_ID = 2_000_000_000;

const testApp = buildTestApp();
const { app, prisma } = testApp;

interface RawRequest {
  readonly method: HTTPMethods;
  readonly url: string;
  readonly authorization?: string;
  readonly contentType?: string;
  readonly idempotencyKey?: string;
  readonly payload?: string;
}

interface WriteSnapshot {
  readonly users: number;
  readonly orders: number;
  readonly items: number;
  readonly history: number;
  readonly events: number;
}

let anna: AuthedUser;
let boris: AuthedUser;
let ticket: number;
let borisOrder: number;
let keySeq = 0;

async function send(request: RawRequest): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = {};
  if (request.authorization !== undefined) headers.authorization = request.authorization;
  if (request.contentType !== undefined) headers['content-type'] = request.contentType;
  if (request.idempotencyKey !== undefined) headers['idempotency-key'] = request.idempotencyKey;
  return app.inject({ method: request.method, url: request.url, headers, payload: request.payload });
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

function nextKey(): string {
  keySeq += 1;
  return `auth-key-${keySeq}`;
}

function orderBody(): string {
  return JSON.stringify({ items: [{ productId: ticket, quantity: 1 }] });
}

async function placeOrder(owner: AuthedUser): Promise<number> {
  const response = await send({
    method: 'POST',
    url: '/orders',
    authorization: bearer(owner.accessToken),
    contentType: 'application/json',
    idempotencyKey: nextKey(),
    payload: orderBody(),
  });
  expect(response.statusCode).toBe(201);
  return OrderDto.parse(response.json()).id;
}

// A user with no orders can be deleted (orders.user_id is ON DELETE RESTRICT); their token stays valid.
async function deleteUser(user: AuthedUser): Promise<void> {
  await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });
}

async function writeSnapshot(): Promise<WriteSnapshot> {
  return {
    users: await prisma.user.count(),
    orders: await prisma.order.count(),
    items: await prisma.orderItem.count(),
    history: await prisma.orderStatusHistory.count(),
    events: await prisma.outboxEvent.count(),
  };
}

function pathOf(url: string): string {
  return url.split('?')[0] ?? url;
}

/** Asserts the one 401 every credential failure of /orders* produces, body and headers in full. */
function expectBearer401(response: LightMyRequestResponse, url: string): void {
  expect(response.statusCode).toBe(401);
  expect(response.headers['www-authenticate']).toBe('Bearer');
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(ProblemDetails.parse(response.json())).toEqual({
    type: 'about:blank',
    title: 'Unauthorized',
    status: 401,
    code: 'UNAUTHORIZED',
    detail: 'Authentication required',
    instance: pathOf(url),
    requestId: response.headers['x-request-id'],
  });
}

/** HEAD carries no body: status and the challenge header are what the client sees. */
function expectHead401(response: LightMyRequestResponse): void {
  expect(response.statusCode).toBe(401);
  expect(response.headers['www-authenticate']).toBe('Bearer');
  expect(response.body).toBe('');
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  keySeq = 0;
  anna = await registerUser(app, prisma, 'anna@example.com');
  boris = await registerUser(app, prisma, 'boris@example.com');
  ticket = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: 1000 } })).id;
  borisOrder = await placeOrder(boris);
});

afterAll(async () => {
  await testApp.close();
});

interface FrameworkCase {
  readonly name: string;
  readonly contentType: string;
  readonly payload: string;
  readonly status: number;
  readonly code: string;
}

const FRAMEWORK_CASES: readonly FrameworkCase[] = [
  { name: 'a text/plain body', contentType: 'text/plain', payload: 'x', status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' },
  { name: 'broken JSON', contentType: 'application/json', payload: '{"items":', status: 400, code: 'BAD_REQUEST' },
  { name: 'an empty JSON body', contentType: 'application/json', payload: '', status: 400, code: 'BAD_REQUEST' },
  { name: 'a JSON body of 1 MiB + 1 byte', contentType: 'application/json', payload: OVERSIZED_JSON, status: 413, code: 'PAYLOAD_TOO_LARGE' },
];

describe('POST /orders: authentication runs before body parsing (F4)', () => {
  it('builds the oversized body exactly one byte over 1 MiB', () => {
    expect(Buffer.byteLength(OVERSIZED_JSON)).toBe(ONE_MIB + 1);
  });

  it.each(FRAMEWORK_CASES)('answers 401 (not $status) to $name without a token and writes nothing', async ({ contentType, payload }) => {
    const before = await writeSnapshot();

    const response = await send({ method: 'POST', url: '/orders', contentType, payload, idempotencyKey: nextKey() });

    expectBearer401(response, '/orders');
    expect(await writeSnapshot()).toEqual(before);
  });

  it.each(FRAMEWORK_CASES)('answers 401 (not $status) to $name with a malformed token', async ({ contentType, payload }) => {
    const response = await send({
      method: 'POST',
      url: '/orders',
      authorization: 'Bearer not-a-jwt',
      contentType,
      payload,
      idempotencyKey: nextKey(),
    });

    expectBearer401(response, '/orders');
  });

  it.each(FRAMEWORK_CASES)('answers 401 (not $status) to $name with the valid token of a deleted user', async ({ contentType, payload }) => {
    await deleteUser(anna);
    const before = await writeSnapshot();

    const response = await send({
      method: 'POST',
      url: '/orders',
      authorization: bearer(anna.accessToken),
      contentType,
      payload,
      idempotencyKey: nextKey(),
    });

    expectBearer401(response, '/orders');
    expect(await writeSnapshot()).toEqual(before);
  });

  it.each(FRAMEWORK_CASES)('still answers $status $code to $name with a valid token (counterpart)', async ({ contentType, payload, status, code }) => {
    const before = await writeSnapshot();

    const response = await send({
      method: 'POST',
      url: '/orders',
      authorization: bearer(anna.accessToken),
      contentType,
      payload,
      idempotencyKey: nextKey(),
    });

    expectProblem(response, status, code);
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(await writeSnapshot()).toEqual(before);
  });
});

describe('HEAD on the read routes requires the token (F4)', () => {
  const urls = (): readonly string[] => ['/orders', `/orders/${borisOrder}`, `/orders/${borisOrder}/history`];

  it('answers 401 with the Bearer challenge to HEAD of every read route without a token', async () => {
    const statuses: { readonly url: string; readonly status: number; readonly challenge: unknown }[] = [];
    for (const url of urls()) {
      const response = await send({ method: 'HEAD', url });
      expectHead401(response);
      statuses.push({ url, status: response.statusCode, challenge: response.headers['www-authenticate'] });
    }

    expect(statuses).toEqual(urls().map((url) => ({ url, status: 401, challenge: 'Bearer' })));
  });

  it('answers 401 to HEAD of every read route with the valid token of a deleted user', async () => {
    await deleteUser(anna);

    const responses: LightMyRequestResponse[] = [];
    for (const url of urls()) {
      responses.push(await send({ method: 'HEAD', url, authorization: bearer(anna.accessToken) }));
    }

    for (const response of responses) expectHead401(response);
    expect(responses.map((response) => response.statusCode)).toEqual([401, 401, 401]);
  });

  it('answers 200 to HEAD of every own read route with a valid token (counterpart)', async () => {
    const statuses: { readonly url: string; readonly status: number; readonly body: string }[] = [];
    for (const url of ['/orders', `/orders/${borisOrder}`, `/orders/${borisOrder}/history`]) {
      const response = await send({ method: 'HEAD', url, authorization: bearer(boris.accessToken) });
      statuses.push({ url, status: response.statusCode, body: response.body });
    }

    expect(statuses).toEqual([
      { url: '/orders', status: 200, body: '' },
      { url: `/orders/${borisOrder}`, status: 200, body: '' },
      { url: `/orders/${borisOrder}/history`, status: 200, body: '' },
    ]);
  });
});

describe('a deleted user is refused on every /orders route (F5)', () => {
  const readUrls = (): readonly string[] => ['/orders', `/orders/${borisOrder}`, `/orders/${borisOrder}/history`, '/orders/1'];

  it.each([
    { route: 'GET /orders', template: '/orders' },
    { route: "GET /orders/:id of another user's order", template: '/orders/{borisOrder}' },
    { route: "GET /orders/:id/history of another user's order", template: '/orders/{borisOrder}/history' },
    { route: 'GET /orders/:id of a missing order', template: '/orders/1' },
  ])('answers 401 UNAUTHORIZED to $route with the valid token of a deleted user', async ({ template }) => {
    await deleteUser(anna);
    const url = template.replace('{borisOrder}', String(borisOrder));

    const response = await send({ method: 'GET', url, authorization: bearer(anna.accessToken) });

    expectBearer401(response, url);
  });

  it('answers 401 to POST /orders with a valid body and key for a deleted user and writes nothing', async () => {
    await deleteUser(anna);
    const before = await writeSnapshot();

    const response = await send({
      method: 'POST',
      url: '/orders',
      authorization: bearer(anna.accessToken),
      contentType: 'application/json',
      idempotencyKey: nextKey(),
      payload: orderBody(),
    });

    expectBearer401(response, '/orders');
    expect(await writeSnapshot()).toEqual(before);
  });

  it('answers 401 (not 400) to POST /orders of a deleted user without a key and with empty items', async () => {
    await deleteUser(anna);

    const response = await send({
      method: 'POST',
      url: '/orders',
      authorization: bearer(anna.accessToken),
      contentType: 'application/json',
      payload: JSON.stringify({ items: [] }),
    });

    expectBearer401(response, '/orders');
  });

  it('answers 401 (not 400) to GET /orders?limit=0 and GET /orders/0 of a deleted user', async () => {
    await deleteUser(anna);

    const list = await send({ method: 'GET', url: '/orders?limit=0', authorization: bearer(anna.accessToken) });
    const byId = await send({ method: 'GET', url: '/orders/0', authorization: bearer(anna.accessToken) });

    expectBearer401(list, '/orders?limit=0');
    expectBearer401(byId, '/orders/0');
  });

  it('gives a deleted user the same body (apart from requestId) as a malformed token, on every route', async () => {
    await deleteUser(anna);
    const strip = (response: LightMyRequestResponse): unknown => ({ ...ProblemDetails.parse(response.json()), requestId: undefined });

    const pairs: { readonly deleted: unknown; readonly malformed: unknown; readonly deletedChallenge: unknown }[] = [];
    for (const url of readUrls()) {
      const deleted = await send({ method: 'GET', url, authorization: bearer(anna.accessToken) });
      const malformed = await send({ method: 'GET', url, authorization: 'Bearer not-a-jwt' });
      pairs.push({ deleted: strip(deleted), malformed: strip(malformed), deletedChallenge: deleted.headers['www-authenticate'] });
    }

    expect(pairs).toEqual(pairs.map(({ malformed }) => ({ deleted: malformed, malformed, deletedChallenge: 'Bearer' })));
    expect(pairs.map(({ malformed }) => malformed)).toEqual(
      readUrls().map((url) => ({
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        code: 'UNAUTHORIZED',
        detail: 'Authentication required',
        instance: url,
        requestId: undefined,
      })),
    );
  });

  it('turns 200 into 401 for the same token once the user is deleted mid-session', async () => {
    const whileAlive = await send({ method: 'GET', url: '/orders', authorization: bearer(anna.accessToken) });
    await deleteUser(anna);

    const afterDelete = await send({ method: 'GET', url: '/orders', authorization: bearer(anna.accessToken) });

    expect(whileAlive.statusCode).toBe(200);
    expect(whileAlive.json()).toEqual({ items: [], nextCursor: null });
    expectBearer401(afterDelete, '/orders');
  });

  it('keeps serving other users: deleting anna leaves boris with 200 on his order', async () => {
    await deleteUser(anna);

    const response = await send({ method: 'GET', url: `/orders/${borisOrder}`, authorization: bearer(boris.accessToken) });

    expect(response.statusCode).toBe(200);
    expect(OrderDto.parse(response.json())).toMatchObject({ id: borisOrder, userId: boris.id });
  });

  it.each([
    { name: 'an id that never existed', userId: NEVER_EXISTED_USER_ID },
    { name: 'INT4_MAX (last valid sub)', userId: INT4_MAX },
  ])('answers 401 to GET /orders for a well-signed token of $name', async ({ userId }) => {
    const token = await signAccessToken(TEST_JWT_SECRET, { userId, now: TEST_NOW });

    const response = await send({ method: 'GET', url: '/orders', authorization: bearer(token) });

    expectBearer401(response, '/orders');
  });
});
