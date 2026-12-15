import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { OrderDto } from '@orders/contracts';
import {
  ANNA,
  BORIS,
  JSON_CONTENT_TYPE,
  expectUnauthorizedProblem,
  fulfilledValue,
  raceBehindUserDeletion,
  truncateAll,
} from '@orders/core/testing';
import { bearerAuthorization, registerUser } from '../../../testing/auth/index.ts';
import type { AuthedUser, OrderWriteCounts } from '../../../testing/types.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';
import { BEARER_CHALLENGE } from '../../../auth/authenticate/index.ts';

// The requireUser hook (onRequest) has already passed when preHandler runs; a request carrying this header
// has its user deleted right there, so createOrder meets a user who is gone between the hook and the insert.
const DELETE_USER_HEADER = 'x-test-delete-user';

const testApp = buildTestApp();
const { app, prisma } = testApp;

let anna: AuthedUser;
let boris: AuthedUser;
let ticket: number;

app.addHook('preHandler', async (request) => {
  const userId = request.headers[DELETE_USER_HEADER];
  if (typeof userId !== 'string') return;
  await prisma.refreshToken.deleteMany({ where: { userId: Number(userId) } });
  await prisma.user.delete({ where: { id: Number(userId) } });
});

async function postOrder(user: AuthedUser, key: string, deleteMidRequest: boolean): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = {
    authorization: bearerAuthorization(user.accessToken),
    'content-type': JSON_CONTENT_TYPE,
    'idempotency-key': key,
  };
  if (deleteMidRequest) headers[DELETE_USER_HEADER] = String(user.id);
  const payload = JSON.stringify({ items: [{ productId: ticket, quantity: 1 }] });
  return app.inject({ method: 'POST', url: '/orders', headers, payload });
}

async function writeSnapshot(): Promise<OrderWriteCounts> {
  return {
    orders: await prisma.order.count(),
    items: await prisma.orderItem.count(),
    history: await prisma.orderStatusHistory.count(),
    events: await prisma.outboxEvent.count(),
  };
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  anna = await registerUser(app, prisma, ANNA.email);
  boris = await registerUser(app, prisma, BORIS.email);
  ticket = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: 1000 } })).id;
  // oxlint-disable-next-line vitest/no-standalone-expect -- a setup precondition: Boris's order must exist before each test
  expect((await postOrder(boris, 'boris-key', false)).statusCode).toBe(201);
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /orders: a user deleted between the auth hook and the insert', () => {
  it('answers 401 with the Bearer challenge (not 404 NOT_FOUND user) and writes nothing', async () => {
    const before = await writeSnapshot();

    const response = await postOrder(anna, 'anna-key', true);

    expectUnauthorizedProblem(response, { url: '/orders', challenge: BEARER_CHALLENGE });
    expect(before).toEqual({ orders: 1, items: 1, history: 1, events: 1 });
    expect(await writeSnapshot()).toEqual(before);
    expect(await prisma.user.findUnique({ where: { id: anna.id } })).toBeNull();
  });

  it('answers 401 (not 500) when the user is deleted after the existence check, while the INSERT checks its foreign key', async () => {
    // Arrange
    const before = await writeSnapshot();

    // Act: a gate holds anna's users row; the request passes the hook and createOrder's existence check (plain
    // reads), blocks in the orders INSERT's foreign-key check, and the gate deletes anna and commits.
    const [outcome] = await raceBehindUserDeletion(anna.id, async () => postOrder(anna, 'anna-key', false));

    // Assert
    const response = fulfilledValue(outcome);
    expectUnauthorizedProblem(response, { url: '/orders', challenge: BEARER_CHALLENGE });
    expect(await writeSnapshot()).toEqual(before);
    expect(await prisma.user.findUnique({ where: { id: anna.id } })).toBeNull();
  });

  it('answers 201 to the same request when the user is not deleted (counterpart)', async () => {
    const response = await postOrder(anna, 'anna-key', false);

    expect(response.statusCode).toBe(201);
    const order = await prisma.order.findFirstOrThrow({ where: { userId: anna.id } });
    expect(OrderDto.parse(response.json())).toEqual({
      id: order.id,
      userId: anna.id,
      status: 'CREATED',
      createdAt: order.createdAt.toISOString(),
      items: [{ productId: ticket, quantity: 1, unitPriceMinor: 1000 }],
      totalMinor: 1000,
    });
    expect(await writeSnapshot()).toEqual({ orders: 2, items: 2, history: 2, events: 2 });
  });
});
