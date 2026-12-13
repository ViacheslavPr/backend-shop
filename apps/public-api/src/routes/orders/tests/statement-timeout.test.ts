import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '@orders/core/http';
import {
  ANNA,
  DATABASE_UNAVAILABLE_DETAIL,
  JSON_CONTENT_TYPE,
  SERVICE_UNAVAILABLE_CODE,
  TEST_STATEMENT_TIMEOUT_MS,
  expectProblem,
  truncateAll,
  withProductRowLocked,
} from '@orders/core/testing';
import { bearerAuthorization, registerUser } from '../../../testing/auth/index.ts';
import type { AuthedUser } from '../../../testing/auth/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';


const testApp = buildTestApp({ statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS });
const { app, prisma } = testApp;
let user: AuthedUser;
let productId: number;

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  user = await registerUser(app, prisma, ANNA.email);
  productId = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: 2500 } })).id;
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /orders: a statement cancelled at statement_timeout', () => {
  it('answers 503 SERVICE_UNAVAILABLE with Retry-After and writes nothing when the item FK check waits past the timeout', async () => {
    // Arrange: the order item's FK check (FOR KEY SHARE on the product) waits behind a FOR UPDATE held by another session.
    const post = async (): Promise<Awaited<ReturnType<typeof app.inject>>> =>
      app.inject({
        method: 'POST',
        url: '/orders',
        headers: {
          'content-type': JSON_CONTENT_TYPE,
          authorization: bearerAuthorization(user.accessToken),
          'idempotency-key': 'timeout-key',
        },
        payload: JSON.stringify({ items: [{ productId, quantity: 1 }] }),
      });

    // Act
    const response = await withProductRowLocked(productId, post);

    // Assert
    const problem = expectProblem(response, 503, SERVICE_UNAVAILABLE_CODE);
    expect(problem.detail).toBe(DATABASE_UNAVAILABLE_DETAIL);
    expect(response.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
    expect({
      orders: await prisma.order.count(),
      items: await prisma.orderItem.count(),
      history: await prisma.orderStatusHistory.count(),
      events: await prisma.outboxEvent.count(),
    }).toEqual({ orders: 0, items: 0, history: 0, events: 0 });
  });

  it('the same request succeeds with 201 once the lock is gone: the 503 was worth retrying', async () => {
    // Act
    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: {
        'content-type': JSON_CONTENT_TYPE,
        authorization: bearerAuthorization(user.accessToken),
        'idempotency-key': 'timeout-key',
      },
      payload: JSON.stringify({ items: [{ productId, quantity: 1 }] }),
    });

    // Assert
    expect(response.statusCode).toBe(201);
    expect(await prisma.order.count()).toBe(1);
  });
});
