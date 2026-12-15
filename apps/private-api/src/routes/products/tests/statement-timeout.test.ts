import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_KEY_HEADER } from '@orders/contracts';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS, DB_FAILURE_STATEMENT_TIMEOUT } from '@orders/core/http';
import {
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
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

const PRICE_MINOR = 2500;
const NEW_PRICE_MINOR = 3000;

// The production pair scaled down at its own ratio (DATABASE_STATEMENT_TIMEOUT_MS : DATABASE_TRANSACTION_TIMEOUT_MS).
const testApp = buildTestApp({
  statementTimeoutMs: TEST_SCALED_STATEMENT_TIMEOUT_MS,
  transactionTimeoutMs: TEST_SCALED_TRANSACTION_TIMEOUT_MS,
});
const { app, prisma } = testApp;
let productId: number;

async function changePrice(): Promise<Awaited<ReturnType<typeof app.inject>>> {
  return app.inject({
    method: 'PATCH',
    url: `/products/${productId}/price`,
    headers: { [API_KEY_HEADER]: TEST_API_KEY, 'content-type': JSON_CONTENT_TYPE },
    payload: JSON.stringify({ priceMinor: NEW_PRICE_MINOR }),
  });
}

async function storedState(): Promise<Record<string, unknown>> {
  return {
    products: await prisma.product.findMany({ select: { id: true, priceMinor: true } }),
    events: await prisma.outboxEvent.findMany({ select: { type: true } }),
  };
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  productId = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: PRICE_MINOR } })).id;
  testApp.rawLines.length = 0;
});

afterAll(async () => {
  await testApp.close();
});

describe('PATCH /products/:id/price: a statement cancelled at statement_timeout', () => {
  // The lock is released only after the transaction timeout: at the production ratio the statement timeout has
  // already cancelled the price change's row lock wait (503); were the statement timeout the longer one, the UPDATE
  // would get the lock on an expired transaction and the request would end in a 500.
  it('answers 503 with Retry-After and changes nothing, logs dbFailure, and the same request then succeeds once the lock is gone', async () => {
    // Arrange: the price change's FOR NO KEY UPDATE waits behind a FOR UPDATE held by another session.
    const { pending } = await withProductRowLocked(productId, async () => {
      const changing = changePrice();
      await sleep(TEST_LOCK_HELD_PAST_TRANSACTION_MS);
      return { pending: changing };
    });

    // Act
    const refused = await pending;
    const afterRefusal = await storedState();
    const retried = await changePrice();

    // Assert
    const problem = expectProblem(refused, 503, SERVICE_UNAVAILABLE_CODE);
    expect(problem.detail).toBe(DATABASE_UNAVAILABLE_DETAIL);
    expect(refused.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
    expect(
      testApp
        .logLines()
        .filter((line) => line['level'] === LEVEL_ERROR)
        .map((line) => line['dbFailure']),
    ).toEqual([DB_FAILURE_STATEMENT_TIMEOUT]);
    expect(afterRefusal).toEqual({ products: [{ id: productId, priceMinor: PRICE_MINOR }], events: [] });
    expect(retried.statusCode).toBe(200);
    expect(await storedState()).toEqual({
      products: [{ id: productId, priceMinor: NEW_PRICE_MINOR }],
      events: [{ type: 'product.price_changed' }],
    });
  });
});
