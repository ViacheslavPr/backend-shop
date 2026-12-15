import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { API_KEY_HEADER, MAX_IDEMPOTENCY_KEY_LENGTH, ProductDto } from '@orders/contracts';
import { JSON_CONTENT_TYPE, bodyOf, expectProblem, issuePathsOf, truncateAll } from '@orders/core/testing';
import { TEST_API_KEY } from '../../../testing/api-key/index.ts';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

const testApp = buildTestApp();
const { app, prisma } = testApp;
const PRODUCT_KEY = 'post-products-key-1';
const KEYBOARD = { name: 'Keyboard', priceMinor: 7_990 } as const;

async function post(payload: unknown, key?: string): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { [API_KEY_HEADER]: TEST_API_KEY, 'content-type': JSON_CONTENT_TYPE };
  if (key !== undefined) {
    headers['idempotency-key'] = key;
  }
  return app.inject({ method: 'POST', url: '/products', headers, payload: JSON.stringify(payload) });
}

async function snapshot(): Promise<{
  products: { id: number; name: string; priceMinor: number; idempotencyKey: string | null }[];
  events: string[];
}> {
  const products = await prisma.product.findMany({
    select: { id: true, name: true, priceMinor: true, idempotencyKey: true },
    orderBy: { id: 'asc' },
  });
  const events = await prisma.outboxEvent.findMany({ select: { type: true }, orderBy: { id: 'asc' } });
  return { products, events: events.map(({ type }) => type) };
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /products without Idempotency-Key (optional: the old behaviour)', () => {
  it('answers 201 every time and creates a product per request', async () => {
    // Act
    const first = await post(KEYBOARD);
    const second = await post(KEYBOARD);

    // Assert
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(await snapshot()).toEqual({
      products: [
        { id: 1, ...KEYBOARD, idempotencyKey: null },
        { id: 2, ...KEYBOARD, idempotencyKey: null },
      ],
      events: ['product.created', 'product.created'],
    });
  });
});

describe('POST /products with Idempotency-Key', () => {
  it('answers 201 the first time and 200 with the same body on a retry; one product, one product.created', async () => {
    // Act
    const first = await post(KEYBOARD, PRODUCT_KEY);
    const retry = await post(KEYBOARD, PRODUCT_KEY);

    // Assert
    expect([first.statusCode, retry.statusCode]).toEqual([201, 200]);
    const created = ProductDto.parse(bodyOf(first));
    expect(created).toMatchObject({ id: 1, ...KEYBOARD });
    expect(ProductDto.parse(bodyOf(retry))).toEqual(created);
    expect(await snapshot()).toEqual({
      products: [{ id: 1, ...KEYBOARD, idempotencyKey: PRODUCT_KEY }],
      events: ['product.created'],
    });
  });

  it('answers 409 IDEMPOTENCY_CONFLICT for another body under the same key and keeps the original', async () => {
    // Arrange
    await post(KEYBOARD, PRODUCT_KEY);

    // Act
    const conflict = await post({ ...KEYBOARD, priceMinor: KEYBOARD.priceMinor + 1 }, PRODUCT_KEY);

    // Assert
    expectProblem(conflict, 409, 'IDEMPOTENCY_CONFLICT');
    expect(await snapshot()).toEqual({
      products: [{ id: 1, ...KEYBOARD, idempotencyKey: PRODUCT_KEY }],
      events: ['product.created'],
    });
  });

  it('two identical requests at once: one 201, one 200, one product and one product.created event', async () => {
    // Act
    const responses = await Promise.all([post(KEYBOARD, PRODUCT_KEY), post(KEYBOARD, PRODUCT_KEY)]);

    // Assert
    expect(responses.map(({ statusCode }) => statusCode).toSorted((a, b) => a - b)).toEqual([200, 201]);
    const [firstBody, secondBody] = responses.map((response) => ProductDto.parse(bodyOf(response)));
    expect(secondBody).toEqual(firstBody);
    expect(await snapshot()).toEqual({
      products: [{ id: 1, ...KEYBOARD, idempotencyKey: PRODUCT_KEY }],
      events: ['product.created'],
    });
  });

  it.each([
    { name: 'empty', key: '' },
    { name: '201 characters', key: 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1) },
    { name: 'with a space', key: 'a b' },
    { name: 'non-ASCII', key: 'ключ' },
  ])('rejects a $name key with 400 at path ["idempotency-key"] and writes nothing', async ({ key }) => {
    // Act
    const response = await post(KEYBOARD, key);

    // Assert
    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePathsOf(problem)).toEqual([['idempotency-key']]);
    expect(await snapshot()).toEqual({ products: [], events: [] });
  });

  it('accepts a 200-character key (boundary) and stores it', async () => {
    // Arrange
    const key = 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH);

    // Act
    const response = await post(KEYBOARD, key);

    // Assert
    expect(response.statusCode).toBe(201);
    expect(await snapshot()).toEqual({
      products: [{ id: 1, ...KEYBOARD, idempotencyKey: key }],
      events: ['product.created'],
    });
  });
});
