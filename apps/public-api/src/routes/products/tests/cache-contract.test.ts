import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { CATALOG_GENERATION_KEY, CATALOG_TTL_SECONDS, productKey, productListKey } from '@orders/core';
import type { RedisClient } from '@orders/core';
import type { ProductDto } from '@orders/contracts';
import {
  TEST_TX_TIMEOUT_MS,
  bodyOf,
  deferred,
  keysExceptRateLimits,
  lockGateOf,
  openTestRedis,
  testPrisma,
  truncateAll,
  waitForLockWaiters,
} from '@orders/core/testing';
import type { LockGate } from '@orders/core/testing';
import { buildTestApp } from '../../../testing/build-test-app/index.ts';

// The catalog cache is the only contract between public-api (reads) and the writers (private-api, the worker): the
// keys and the generation token of @orders/core's catalog-keys. A write leaves the product and list keys deleted and a
// new generation token; private-api's tests assert that state. This file asserts the reader's side from that state
// alone, set up by hand with core's key functions, so neither app needs the other.

const testApp = buildTestApp();
const { app, prisma } = testApp;
let inspector: RedisClient;

/** What a committed catalog write leaves in Redis, as private-api's tests assert it. */
async function applyWriteState(key: string, generation: string): Promise<void> {
  await inspector.multi().set(CATALOG_GENERATION_KEY, generation).del(key).exec();
}

/** A catalog that was written to before: the generation key holds a token. */
async function setGeneration(generation: string): Promise<void> {
  await inspector.set(CATALOG_GENERATION_KEY, generation);
}

async function seedProduct(): Promise<ProductDto> {
  const row = await prisma.product.create({ data: { name: 'Ticket Moscow - Kazan', priceMinor: 150000 } });
  return {
    id: row.id,
    name: row.name,
    priceMinor: row.priceMinor,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The same product with a price the database never held: an entry cached before a write. */
function staleOf(product: ProductDto): ProductDto {
  return { ...product, priceMinor: 1 };
}

interface ReadCase {
  readonly route: string;
  readonly url: (product: ProductDto) => string;
  readonly key: (product: ProductDto) => string;
  readonly body: (product: ProductDto) => ProductDto | ProductDto[];
}

const READS: readonly ReadCase[] = [
  { route: 'GET /products', url: () => '/products', key: () => productListKey(), body: (product) => [product] },
  {
    route: 'GET /products/:id',
    url: (product) => `/products/${product.id}`,
    key: (product) => productKey(product.id),
    body: (product) => product,
  },
];

async function get(url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url });
}

async function stored(key: string): Promise<unknown> {
  const text = await inspector.get(key);
  return text === null ? null : JSON.parse(text);
}

interface ProductsLock {
  /** The transaction holding the lock: reads blocked behind it are counted by waitForLockWaiters. */
  readonly gate: LockGate;
  readonly release: () => Promise<void>;
}

/** Holds LOCK TABLE products IN ACCESS EXCLUSIVE MODE until release(): every read of products waits behind it. */
async function lockProducts(): Promise<ProductsLock> {
  const locked = deferred<LockGate>();
  const released = deferred();
  const transaction = testPrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE products IN ACCESS EXCLUSIVE MODE`;
      locked.resolve(await lockGateOf(tx));
      await released.promise;
    },
    { timeout: TEST_TX_TIMEOUT_MS },
  );
  await Promise.race([locked.promise, transaction]);
  return {
    gate: await locked.promise,
    release: async () => {
      released.resolve();
      await transaction;
    },
  };
}

beforeAll(async () => {
  inspector = await openTestRedis();
  await app.ready();
});

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
});

afterAll(async () => {
  inspector.disconnect();
  await testApp.close();
});

describe.each(READS)(
  '$route reads the catalog cache through the keys and generation of @orders/core',
  ({ url, key, body }) => {
    it('serves a stale entry found under the core key, not the database', async () => {
      const product = await seedProduct();
      await inspector.set(key(product), JSON.stringify(body(staleOf(product))), 'EX', CATALOG_TTL_SECONDS);

      const response = await get(url(product));

      expect(response.statusCode).toBe(200);
      expect(bodyOf(response)).toEqual(body(staleOf(product)));
      expect(await keysExceptRateLimits(inspector)).toEqual([key(product)]);
    });

    it('after a write state (key deleted, generation renewed) serves the database and caches it under the same key', async () => {
      const product = await seedProduct();
      await inspector.set(key(product), JSON.stringify(body(staleOf(product))), 'EX', CATALOG_TTL_SECONDS);
      await get(url(product));
      await applyWriteState(key(product), 'generation-after-write');

      const response = await get(url(product));

      expect(response.statusCode).toBe(200);
      expect(bodyOf(response)).toEqual(body(product));
      expect(await stored(key(product))).toEqual(body(product));
      // A read never renews the generation: only writers do.
      expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('generation-after-write');
    });

    it('does not cache a value it loaded while the generation was renewed (a write during the read)', async () => {
      const product = await seedProduct();
      await setGeneration('generation-before-read');
      const lock = await lockProducts();
      const pending = get(url(product));
      try {
        await waitForLockWaiters(lock.gate, 1, [pending]);
        await applyWriteState(key(product), 'generation-during-read');
      } finally {
        await lock.release();
      }

      const response = await pending;

      expect(response.statusCode).toBe(200);
      expect(bodyOf(response)).toEqual(body(product));
      expect(await stored(key(product))).toBeNull();
      expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('generation-during-read');
    });

    it('caches a value it loaded while the generation stayed the same (the counterpart of the case above)', async () => {
      const product = await seedProduct();
      await setGeneration('generation-before-read');
      const lock = await lockProducts();
      const pending = get(url(product));
      try {
        await waitForLockWaiters(lock.gate, 1, [pending]);
      } finally {
        await lock.release();
      }

      const response = await pending;

      expect(response.statusCode).toBe(200);
      expect(bodyOf(response)).toEqual(body(product));
      expect(await stored(key(product))).toEqual(body(product));
      expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('generation-before-read');
    });
  },
);
