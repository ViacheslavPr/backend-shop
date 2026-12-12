import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { z } from 'zod';
import { ProblemDetails, ProductDto } from '@orders/contracts';
import { truncateAll } from '@orders/core/testing';
import { bodyOf, expectProblem } from '@orders/core/testing';
import { buildTestApp } from '../../testing/build-test-app/index.ts';

const MAX_INT4 = 2147483647;

const testApp = buildTestApp();
const { app, prisma, rawLines } = testApp;

const Issues = z.object({ issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) })) });

async function seedProducts(): Promise<ProductDto[]> {
  const rows = [
    { name: 'Ticket Moscow - Kazan', priceMinor: 150000 },
    { name: 'Ticket Kazan - Perm', priceMinor: 0 },
    { name: 'Ticket Perm - Omsk', priceMinor: MAX_INT4 },
  ];
  const created: ProductDto[] = [];
  for (const data of rows) {
    const row = await prisma.product.create({ data });
    created.push({
      id: row.id,
      name: row.name,
      priceMinor: row.priceMinor,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return created;
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
  rawLines.length = 0;
});

afterAll(async () => {
  await testApp.close();
});

describe('GET /products', () => {
  it('orders by id, not by insertion order (explicit ids 3, 1, 2)', async () => {
    for (const id of [3, 1, 2]) {
      await prisma.product.create({ data: { id, name: `Product ${id}`, priceMinor: id * 100 } });
    }

    const response = await app.inject({ method: 'GET', url: '/products' });

    expect(response.statusCode).toBe(200);
    expect(z.array(ProductDto).parse(bodyOf(response)).map((p) => [p.id, p.name, p.priceMinor])).toEqual([
      [1, 'Product 1', 100],
      [2, 'Product 2', 200],
      [3, 'Product 3', 300],
    ]);
  });

  it('answers 200 with an empty array for an empty catalog', async () => {
    const response = await app.inject({ method: 'GET', url: '/products' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect(bodyOf(response)).toEqual([]);
  });

  it('returns all products sorted by id with values equal to the database rows', async () => {
    const expected = await seedProducts();

    const response = await app.inject({ method: 'GET', url: '/products' });

    expect(response.statusCode).toBe(200);
    const body = bodyOf(response);
    expect(z.array(ProductDto).parse(body)).toEqual(expected);
    expect(body).toEqual(expected);
    expect(expected.map((p) => p.id)).toEqual([...expected.map((p) => p.id)].sort((a, b) => a - b));
  });

  it('is public: a garbage Authorization header does not change the answer', async () => {
    const expected = await seedProducts();

    const response = await app.inject({ method: 'GET', url: '/products', headers: { authorization: 'Bearer x' } });

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(expected);
  });

  it('does not modify the catalog', async () => {
    const expected = await seedProducts();

    const response = await app.inject({ method: 'GET', url: '/products' });

    expect(response.statusCode).toBe(200);
    const rows = await prisma.product.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((r) => ({ id: r.id, name: r.name, priceMinor: r.priceMinor }))).toEqual(
      expected.map((p) => ({ id: p.id, name: p.name, priceMinor: p.priceMinor })),
    );
  });
});

describe('GET /products/:id', () => {
  it('returns the full body of an existing product and leaves the others out', async () => {
    const [first, second] = await seedProducts();

    const response = await app.inject({ method: 'GET', url: `/products/${second?.id}` });

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(second);
    expect(ProductDto.parse(bodyOf(response))).toEqual(second);
    expect(bodyOf(response)).not.toEqual(first);
  });

  it('is public: a garbage Authorization header does not change the answer', async () => {
    const [first] = await seedProducts();

    const response = await app.inject({
      method: 'GET',
      url: `/products/${first?.id}`,
      headers: { authorization: 'Bearer x' },
    });

    expect(response.statusCode).toBe(200);
    expect(bodyOf(response)).toEqual(first);
  });

  it('answers 404 NOT_FOUND with entity "product" for the largest valid id (int4 max)', async () => {
    await seedProducts();

    const response = await app.inject({ method: 'GET', url: `/products/${MAX_INT4}` });

    const problem = expectProblem(response, 404, 'NOT_FOUND');
    expect(problem.details).toEqual({ entity: 'product' });
  });

  it('answers 404 for a well-formed id that does not exist (empty catalog, id 1)', async () => {
    const response = await app.inject({ method: 'GET', url: '/products/1' });

    const problem = expectProblem(response, 404, 'NOT_FOUND');
    expect(problem.details).toEqual({ entity: 'product' });
  });

  it.each([
    { name: '0', id: '0' },
    { name: '-1', id: '-1' },
    { name: '01 (leading zero)', id: '01' },
    { name: '1e1 (exponent)', id: '1e1' },
    { name: 'abc', id: 'abc' },
    { name: '2147483648 (int4 max + 1)', id: '2147483648' },
  ])('rejects id $name with 400 VALIDATION_FAILED at path ["id"]', async ({ id }) => {
    await seedProducts();

    const response = await app.inject({ method: 'GET', url: `/products/${id}` });

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    const { issues } = Issues.parse(problem.details);
    expect(issues.map((issue) => issue.path)).toEqual([['id']]);
  });
});
