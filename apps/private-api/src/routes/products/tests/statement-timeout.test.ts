import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_KEY_HEADER } from '@orders/contracts';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '@orders/core/http';
import {
  DATABASE_UNAVAILABLE_DETAIL,
  JSON_CONTENT_TYPE,
  SERVICE_UNAVAILABLE_CODE,
  TEST_STATEMENT_TIMEOUT_MS,
  expectProblem,
  truncateAll,
  withProductRowLocked,
} from '@orders/core/testing';
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

const PRICE_MINOR = 2500;
const NEW_PRICE_MINOR = 3000;

const testApp = buildTestApp({ statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS });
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

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  productId = (await prisma.product.create({ data: { name: 'Ticket', priceMinor: PRICE_MINOR } })).id;
});

afterAll(async () => {
  await testApp.close();
});

describe('PATCH /products/:id/price: a statement cancelled at statement_timeout', () => {
  it('answers 503 SERVICE_UNAVAILABLE with Retry-After and changes nothing when the row lock waits past the timeout', async () => {
    // Act: the price change's FOR NO KEY UPDATE waits behind a FOR UPDATE held by another session.
    const response = await withProductRowLocked(productId, changePrice);

    // Assert
    const problem = expectProblem(response, 503, SERVICE_UNAVAILABLE_CODE);
    expect(problem.detail).toBe(DATABASE_UNAVAILABLE_DETAIL);
    expect(response.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
    expect(await prisma.product.findMany({ select: { id: true, priceMinor: true } })).toEqual([
      { id: productId, priceMinor: PRICE_MINOR },
    ]);
    expect(await prisma.outboxEvent.count()).toBe(0);
  });

  it('the same request succeeds with 200 once the lock is gone: the 503 was worth retrying', async () => {
    // Act
    const response = await changePrice();

    // Assert
    expect(response.statusCode).toBe(200);
    expect(await prisma.product.findMany({ select: { id: true, priceMinor: true } })).toEqual([
      { id: productId, priceMinor: NEW_PRICE_MINOR },
    ]);
  });
});
