import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS, DB_FAILURE_STATEMENT_TIMEOUT } from '@orders/core/http';
import {
  ANNA,
  DATABASE_UNAVAILABLE_DETAIL,
  JSON_CONTENT_TYPE,
  LEVEL_ERROR,
  SERVICE_UNAVAILABLE_CODE,
  TEST_LOCK_HELD_PAST_TRANSACTION_MS,
  TEST_SCALED_STATEMENT_TIMEOUT_MS,
  TEST_SCALED_TRANSACTION_TIMEOUT_MS,
  expectProblem,
  truncateAll,
  withProductRowLocked,
} from '@orders/core/testing';
import { bearerAuthorization, registerUser } from '../../../testing/auth/index.ts';
import type { AuthedUser } from '../../../testing/types.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

// The production pair scaled down at its own ratio (DATABASE_STATEMENT_TIMEOUT_MS : DATABASE_TRANSACTION_TIMEOUT_MS).
const testApp = buildTestApp({
  statementTimeoutMs: TEST_SCALED_STATEMENT_TIMEOUT_MS,
  transactionTimeoutMs: TEST_SCALED_TRANSACTION_TIMEOUT_MS,
});
const { app, prisma } = testApp;
const KEY = 'timeout-key';
const PRICE_MINOR = 2_400;
let user: AuthedUser;
let productId: number;

async function postOrder(): Promise<Awaited<ReturnType<typeof app.inject>>> {
  return app.inject({
    method: 'POST',
    url: '/orders',
    headers: {
      'content-type': JSON_CONTENT_TYPE,
      authorization: bearerAuthorization(user.accessToken),
      'idempotency-key': KEY,
    },
    payload: JSON.stringify({ items: [{ productId, quantity: 1 }] }),
  });
}

/** Error log lines so far: message, dbFailure and the last line of the error message. */
function errorLines(): Record<string, unknown>[] {
  return testApp
    .logLines()
    .filter((line) => line['level'] === LEVEL_ERROR)
    .map((line) => ({
      msg: line['msg'],
      dbFailure: line['dbFailure'],
      err: String((line['err'] as { message?: unknown } | undefined)?.message ?? '').trim().split('\n').at(-1),
    }));
}

async function storedState(): Promise<Record<string, unknown>> {
  return {
    orders: await prisma.order.findMany({ select: { userId: true, idempotencyKey: true, status: true } }),
    items: await prisma.orderItem.findMany({ select: { productId: true, quantity: true, unitPriceMinor: true } }),
    history: await prisma.orderStatusHistory.findMany({ select: { fromStatus: true, toStatus: true } }),
    events: await prisma.outboxEvent.findMany({ select: { type: true } }),
  };
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  user = await registerUser(app, prisma, ANNA.email);
  productId = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: PRICE_MINOR } })).id;
  testApp.rawLines.length = 0;
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /orders: a statement cancelled at statement_timeout', () => {
  // The lock is released only after the transaction timeout: at the production ratio the statement timeout has
  // already cancelled the item's FK check (503); were the statement timeout the longer one, the check would get the
  // lock on an expired transaction and the request would end in a 500.
  it('answers 503 with Retry-After and writes nothing, logs dbFailure, and the same request then succeeds once the lock is gone', async () => {
    // Arrange: the order item's FK check (FOR KEY SHARE on the product) waits behind a FOR UPDATE held by another session.
    const { pending } = await withProductRowLocked(productId, async () => {
      const posting = postOrder();
      await sleep(TEST_LOCK_HELD_PAST_TRANSACTION_MS);
      return { pending: posting };
    });

    // Act
    const refused = await pending;
    const refusalErrors = errorLines();
    const afterRefusal = await storedState();
    const retried = await postOrder();

    // Assert
    const problem = expectProblem(refused, 503, SERVICE_UNAVAILABLE_CODE);
    expect(problem.detail).toBe(DATABASE_UNAVAILABLE_DETAIL);
    expect(refused.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
    expect(refusalErrors).toEqual([{ msg: 'Unhandled error', dbFailure: DB_FAILURE_STATEMENT_TIMEOUT, err: expect.any(String) }]);
    expect(afterRefusal).toEqual({ orders: [], items: [], history: [], events: [] });
    expect(retried.statusCode).toBe(201);
    expect(errorLines()).toEqual(refusalErrors);
    expect(await storedState()).toEqual({
      orders: [{ userId: user.id, idempotencyKey: KEY, status: 'CREATED' }],
      items: [{ productId, quantity: 1, unitPriceMinor: PRICE_MINOR }],
      history: [{ fromStatus: null, toStatus: 'CREATED' }],
      events: [{ type: 'order.created' }],
    });
  });
});
