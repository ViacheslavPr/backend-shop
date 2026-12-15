import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { NotFoundError } from '@orders/core';
import { ProductDto } from '@orders/contracts';
import { freePort, rejectionOf } from '@orders/core/testing';
import {
  CATALOG_GENERATION_KEY,
  createRedisClient,
  invalidateProduct,
  productKey,
  readThrough,
} from '../../../../index.ts';
import { flushTestRedis, testRedisUrl } from '../../../../testing/redis/index.ts';
import {
  SANITIZED_ERROR,
  plainClient,
  recordingLog,
  redisTracker,
  waitReady,
} from '../../../../testing/redis/redis/index.ts';
import { productFixture } from '../../../../testing/redis/product/index.ts';
import { CACHE_UNAVAILABLE_MESSAGE } from '../cache-unavailable/index.ts';

const KEY = productKey(7);
const TTL_SECONDS = 30;
/** Longer than the client's command timeout, so a read during the pause can only end by timing out. */
const REDIS_PAUSE_MS = 600;
const STALE = productFixture(7, 1000);
const FRESH = productFixture(7, 2000);

const clients = redisTracker();
const { track } = clients;

let redis: Redis;
let inspector: Redis;

beforeEach(async () => {
  inspector = track(plainClient(testRedisUrl));
  redis = track(createRedisClient(testRedisUrl, recordingLog()));
  await waitReady(redis);
  await flushTestRedis(inspector);
});

afterEach(() => {
  clients.releaseAll();
});

function spec(load: () => Promise<ProductDto>): Parameters<typeof readThrough<ProductDto>>[1] {
  return { key: KEY, schema: ProductDto, ttlSeconds: TTL_SECONDS, load };
}

describe('readThrough: miss, hit, ttl', () => {
  it('loads once on a miss, stores the JSON of the result and sets a ttl in 1..ttlSeconds', async () => {
    // Arrange
    const log = recordingLog();
    const load = vi.fn<() => Promise<ProductDto>>(async () => STALE);

    // Act
    const result = await readThrough({ redis, log }, spec(load));

    // Assert
    expect(result).toEqual(STALE);
    expect(load).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await inspector.get(KEY)) ?? 'null')).toEqual(STALE);
    const ttl = await inspector.ttl(KEY);
    expect(ttl).toBeGreaterThanOrEqual(1);
    expect(ttl).toBeLessThanOrEqual(TTL_SECONDS);
    expect(log.entries).toEqual([]);
  });

  it('caches on the first read when the generation key is absent', async () => {
    // Arrange
    expect(await inspector.exists(CATALOG_GENERATION_KEY)).toBe(0);

    // Act
    await readThrough(
      { redis, log: recordingLog() },
      spec(async () => STALE),
    );

    // Assert
    expect(JSON.parse((await inspector.get(KEY)) ?? 'null')).toEqual(STALE);
    expect(await inspector.exists(CATALOG_GENERATION_KEY)).toBe(0);
  });

  it('serves the second call from Redis without calling load', async () => {
    // Arrange
    const log = recordingLog();
    await readThrough(
      { redis, log },
      spec(async () => STALE),
    );
    const load = vi.fn<() => Promise<ProductDto>>(async () => FRESH);

    // Act
    const result = await readThrough({ redis, log }, spec(load));

    // Assert
    expect(result).toEqual(STALE);
    expect(load).not.toHaveBeenCalled();
    expect(log.entries).toEqual([]);
  });

  it('writes with the generation token present in Redis and leaves the token unchanged', async () => {
    // Arrange
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');
    const log = recordingLog();

    // Act
    const result = await readThrough(
      { redis, log },
      spec(async () => STALE),
    );

    // Assert
    expect(result).toEqual(STALE);
    expect(JSON.parse((await inspector.get(KEY)) ?? 'null')).toEqual(STALE);
    expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('token-a');
  });

  it('does not touch keys of other entries (containment)', async () => {
    // Arrange
    const other = productKey(8);
    await inspector.set(other, 'untouched');

    // Act
    await readThrough(
      { redis, log: recordingLog() },
      spec(async () => STALE),
    );

    // Assert
    expect((await inspector.keys('*')).toSorted()).toEqual([KEY, other].toSorted());
    expect(await inspector.get(other)).toBe('untouched');
  });
});

describe('readThrough: invalid cached entries', () => {
  it.each([
    { title: 'text that is not JSON', stored: 'not json' },
    {
      title: 'JSON that fails the schema (priceMinor is a string)',
      stored: JSON.stringify({ ...STALE, priceMinor: '1' }),
    },
    { title: 'JSON null', stored: 'null' },
    { title: 'an empty JSON array', stored: '[]' },
  ])('treats $title as a miss, warns and overwrites it with the loaded value', async ({ stored }) => {
    // Arrange
    await inspector.set(KEY, stored);
    const log = recordingLog();
    const load = vi.fn<() => Promise<ProductDto>>(async () => FRESH);

    // Act
    const result = await readThrough({ redis, log }, spec(load));

    // Assert
    expect(result).toEqual(FRESH);
    expect(load).toHaveBeenCalledTimes(1);
    expect(log.entries).toEqual([{ context: { op: 'decode', key: KEY }, message: 'cache entry invalid' }]);
    expect(JSON.parse((await inspector.get(KEY)) ?? 'null')).toEqual(FRESH);
  });
});

describe('readThrough: corrupt entry and failing load', () => {
  it.each([
    { title: 'text that is not JSON', stored: 'not json' },
    { title: 'JSON that fails the schema', stored: JSON.stringify({ ...STALE, priceMinor: '1' }) },
  ])('deletes a corrupt entry ($title) when load throws, and rethrows', async ({ stored }) => {
    // Arrange
    await inspector.set(KEY, stored);
    const notFound = new NotFoundError('product');

    // Act
    const error = await rejectionOf(
      readThrough(
        { redis, log: recordingLog() },
        spec(async () => {
          throw notFound;
        }),
      ),
    );

    // Assert
    expect(error).toBe(notFound);
    expect(await inspector.exists(KEY)).toBe(0);
  });
});

describe('readThrough: load failures', () => {
  it('rethrows the very same NotFoundError and caches nothing', async () => {
    // Arrange
    const notFound = new NotFoundError('product');
    const log = recordingLog();

    // Act
    const error = await rejectionOf(
      readThrough(
        { redis, log },
        spec(async () => {
          throw notFound;
        }),
      ),
    );

    // Assert
    expect(error).toBe(notFound);
    expect(await inspector.exists(KEY)).toBe(0);
    expect(await inspector.keys('*')).toEqual([]);
    expect(log.entries).toEqual([]);
  });

  it('caches nothing for an unexpected load error either', async () => {
    // Arrange
    const boom = new Error('db down');

    // Act
    const error = await rejectionOf(
      readThrough(
        { redis, log: recordingLog() },
        spec(async () => {
          throw boom;
        }),
      ),
    );

    // Assert
    expect(error).toBe(boom);
    expect(await inspector.exists(KEY)).toBe(0);
  });
});

describe('readThrough: race with invalidation (writer commits between DB read and cache write)', () => {
  it('does not cache a value read before an invalidation, then caches the fresh one', async () => {
    // Arrange
    const log = recordingLog();
    const deps = { redis, log };
    const staleLoad = vi.fn<() => Promise<ProductDto>>(async () => {
      await invalidateProduct(deps, 7);
      return STALE;
    });

    // Act
    const first = await readThrough(deps, spec(staleLoad));

    // Assert
    expect(first).toEqual(STALE);
    expect(await inspector.exists(KEY)).toBe(0);
    const generationAfter = await inspector.get(CATALOG_GENERATION_KEY);
    expect(generationAfter).not.toBeNull();
    expect(generationAfter).not.toBe('');
    expect(log.entries).toEqual([]);

    // Act: the next reader loads again and stores the fresh value
    const freshLoad = vi.fn<() => Promise<ProductDto>>(async () => FRESH);
    const second = await readThrough(deps, spec(freshLoad));

    // Assert
    expect(second).toEqual(FRESH);
    expect(freshLoad).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await inspector.get(KEY)) ?? 'null')).toEqual(FRESH);
  });

  it.each([
    { title: 'generation key absent when the reader started', before: false },
    { title: 'a previous invalidation had set a token', before: true },
  ])(
    'does not store a stale value after a Redis restart (FLUSHDB) plus invalidation during load: $title',
    async ({ before }) => {
      // Arrange
      const log = recordingLog();
      const deps = { redis, log };
      await (before ? invalidateProduct(deps, 7) : Promise.resolve());
      const tokenAtRead = await inspector.get(CATALOG_GENERATION_KEY);
      const staleLoad = async (): Promise<ProductDto> => {
        await inspector.flushdb();
        await invalidateProduct(deps, 7);
        return STALE;
      };

      // Act
      const result = await readThrough(deps, spec(staleLoad));

      // Assert
      expect(result).toEqual(STALE);
      expect(await inspector.exists(KEY)).toBe(0);
      expect(await inspector.get(CATALOG_GENERATION_KEY)).not.toBe(tokenAtRead);
      expect(log.entries).toEqual([]);
    },
  );

  it('control: without an invalidation inside load the value is cached', async () => {
    // Act
    await readThrough(
      { redis, log: recordingLog() },
      spec(async () => STALE),
    );

    // Assert
    expect(JSON.parse((await inspector.get(KEY)) ?? 'null')).toEqual(STALE);
  });
});

describe('readThrough: Redis unavailable', () => {
  it('returns the loaded value and warns once with op "read" when nothing listens on the port', async () => {
    // Arrange
    const down = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, recordingLog()));
    const log = recordingLog();
    const load = vi.fn<() => Promise<ProductDto>>(async () => STALE);

    // Act
    const result = await readThrough({ redis: down, log }, spec(load));

    // Assert
    expect(result).toEqual(STALE);
    expect(load).toHaveBeenCalledTimes(1);
    expect(log.entries).toEqual([
      { context: { err: SANITIZED_ERROR, op: 'read', key: KEY }, message: CACHE_UNAVAILABLE_MESSAGE },
    ]);
  });

  it('still propagates a load error when Redis is down', async () => {
    // Arrange
    const down = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, recordingLog()));
    const notFound = new NotFoundError('product');

    // Act
    const error = await rejectionOf(
      readThrough(
        { redis: down, log: recordingLog() },
        spec(async () => {
          throw notFound;
        }),
      ),
    );

    // Assert
    expect(error).toBe(notFound);
  });

  it('returns the loaded value within the command timeout when Redis hangs (CLIENT PAUSE 600)', async () => {
    // Arrange
    const log = recordingLog();
    const load = vi.fn<() => Promise<ProductDto>>(async () => STALE);
    await inspector.call('CLIENT', 'PAUSE', String(REDIS_PAUSE_MS), 'ALL');
    const startedAt = performance.now();

    try {
      // Act
      const result = await readThrough({ redis, log }, spec(load));
      const elapsedMs = performance.now() - startedAt;

      // Assert
      expect(result).toEqual(STALE);
      expect(elapsedMs).toBeLessThan(REDIS_PAUSE_MS);
      expect(load).toHaveBeenCalledTimes(1);
      expect(log.entries).toEqual([
        {
          context: { err: { ...SANITIZED_ERROR, message: 'Command timed out' }, op: 'read', key: KEY },
          message: CACHE_UNAVAILABLE_MESSAGE,
        },
      ]);
    } finally {
      await inspector.call('CLIENT', 'UNPAUSE');
    }
  });
});

describe('readThrough: write failure', () => {
  it('returns the loaded value and warns with op "write" when the generation key holds a non-script-safe value', async () => {
    // Arrange: a hash under the generation key makes MGET succeed (nil) but GET inside the script fail with WRONGTYPE.
    await inspector.hset(CATALOG_GENERATION_KEY, 'f', 'v');
    const log = recordingLog();

    // Act
    const result = await readThrough(
      { redis, log },
      spec(async () => STALE),
    );

    // Assert
    expect(result).toEqual(STALE);
    expect(log.entries).toEqual([
      { context: { err: SANITIZED_ERROR, op: 'write', key: KEY }, message: CACHE_UNAVAILABLE_MESSAGE },
    ]);
    expect(await inspector.exists(KEY)).toBe(0);
    expect(JSON.stringify(log.entries)).not.toContain('Product 7');
  });
});
