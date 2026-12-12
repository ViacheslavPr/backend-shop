import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import { freePort } from '@orders/core/testing';
import {
  CATALOG_GENERATION_KEY,
  createRedisClient,
  invalidate,
  invalidateProduct,
  invalidateProductList,
  invalidateProductListOrThrow,
  invalidateProductOrThrow,
  productKey,
  productListKey,
} from '../../../../index.ts';
import { invalidateOrThrow } from './index.ts';
import { flushTestRedis, testRedisUrl } from '../../../../testing/redis/index.ts';
import { SANITIZED_ERROR, plainClient, recordingLog, rejectionOf, waitReady } from '../../../../testing/redis/redis/index.ts';
import { CACHE_UNAVAILABLE_MESSAGE } from '../cache-unavailable/index.ts';

const opened: Redis[] = [];
function track(redis: Redis): Redis {
  opened.push(redis);
  return redis;
}

let redis: Redis;
let inspector: Redis;

beforeEach(async () => {
  inspector = track(plainClient(testRedisUrl));
  redis = track(createRedisClient(testRedisUrl, recordingLog()));
  await waitReady(redis);
  await flushTestRedis(inspector);
  await inspector.mset(productListKey(), 'list', productKey(1), 'one', productKey(2), 'two');
});

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.disconnect();
  }
});

describe('invalidate (generic)', () => {
  it('is a no-op for an empty key list: no warning, generation and keys unchanged', async () => {
    // Arrange
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');
    const log = recordingLog();

    // Act
    await invalidate({ redis, log }, []);

    // Assert
    expect(log.entries).toEqual([]);
    expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('token-a');
    expect(await inspector.mget(productListKey(), productKey(1), productKey(2))).toEqual(['list', 'one', 'two']);
  });

  it('replaces an existing generation with a different non-empty token on every call', async () => {
    // Arrange
    const deps = { redis, log: recordingLog() };
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');

    // Act
    await invalidate(deps, [productKey(1)]);
    const first = await inspector.get(CATALOG_GENERATION_KEY);
    await invalidate(deps, [productKey(1)]);
    const second = await inspector.get(CATALOG_GENERATION_KEY);

    // Assert
    expect(first).not.toBeNull();
    expect(first).not.toBe('');
    expect(first).not.toBe('token-a');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('deletes exactly the given keys and bumps the generation by one', async () => {
    // Arrange
    const log = recordingLog();

    // Act
    await invalidate({ redis, log }, [productKey(1), productKey(2)]);

    // Assert
    expect((await inspector.keys('*')).toSorted()).toEqual([CATALOG_GENERATION_KEY, productListKey()].toSorted());
    expect(await inspector.get(productListKey())).toBe('list');
    expect(await inspector.get(CATALOG_GENERATION_KEY)).not.toBeNull();
    expect(log.entries).toEqual([]);
  });

  it('succeeds for keys that do not exist and still sets a new generation token', async () => {
    // Act
    await invalidate({ redis, log: recordingLog() }, [productKey(999)]);

    // Assert
    expect(await inspector.get(CATALOG_GENERATION_KEY)).not.toBeNull();
    expect(await inspector.mget(productListKey(), productKey(1), productKey(2))).toEqual(['list', 'one', 'two']);
  });
});

describe('invalidateProduct', () => {
  it('removes the product key and the list key, keeps another product, changes the generation token per call', async () => {
    // Arrange
    const deps = { redis, log: recordingLog() };

    // Act
    await invalidateProduct(deps, 1);

    // Assert
    expect(await inspector.exists(productKey(1))).toBe(0);
    expect(await inspector.exists(productListKey())).toBe(0);
    expect(await inspector.get(productKey(2))).toBe('two');
    const first = await inspector.get(CATALOG_GENERATION_KEY);
    expect(first).not.toBeNull();

    // Act: a second call on already-missing keys
    await invalidateProduct(deps, 1);

    // Assert
    const second = await inspector.get(CATALOG_GENERATION_KEY);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(await inspector.get(productKey(2))).toBe('two');
    expect(deps.log.entries).toEqual([]);
  });
});

describe('invalidateProductList', () => {
  it('removes only the list key, keeps product keys, sets a new generation token', async () => {
    // Arrange
    const log = recordingLog();

    // Act
    await invalidateProductList({ redis, log });

    // Assert
    expect(await inspector.exists(productListKey())).toBe(0);
    expect(await inspector.mget(productKey(1), productKey(2))).toEqual(['one', 'two']);
    expect(await inspector.get(CATALOG_GENERATION_KEY)).not.toBeNull();
    expect(log.entries).toEqual([]);
  });
});

describe('invalidate: failures never throw', () => {
  it('resolves and warns with op "invalidate" when Redis is unreachable', async () => {
    // Arrange
    const down = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, recordingLog()));
    const log = recordingLog();

    // Act
    await invalidateProduct({ redis: down, log }, 1);

    // Assert
    expect(log.entries).toEqual([
      {
        context: { err: SANITIZED_ERROR, op: 'invalidate', keys: [productKey(1), productListKey()] },
        message: CACHE_UNAVAILABLE_MESSAGE,
      },
    ]);
    expect(await inspector.mget(productListKey(), productKey(1))).toEqual(['list', 'one']);
  });

  it('overwrites a generation key of any type with a token and does not warn', async () => {
    // Arrange
    await inspector.hset(CATALOG_GENERATION_KEY, 'f', 'v');
    const log = recordingLog();

    // Act
    await invalidateProductList({ redis, log });

    // Assert
    expect(log.entries).toEqual([]);
    expect(await inspector.type(CATALOG_GENERATION_KEY)).toBe('string');
    expect(await inspector.exists(productListKey())).toBe(0);
  });
});

describe('invalidateOrThrow', () => {
  it('deletes exactly the given keys, replaces the generation token, keeps other keys', async () => {
    // Arrange
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');

    // Act
    await invalidateOrThrow(redis, [productKey(1), productListKey()]);

    // Assert
    expect(await inspector.exists(productKey(1), productListKey())).toBe(0);
    expect(await inspector.get(productKey(2))).toBe('two');
    const token = await inspector.get(CATALOG_GENERATION_KEY);
    expect(token).not.toBeNull();
    expect(token).not.toBe('');
    expect(token).not.toBe('token-a');
  });

  it('is a no-op for an empty key list: generation and keys unchanged', async () => {
    // Arrange
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');

    // Act
    await invalidateOrThrow(redis, []);

    // Assert
    expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('token-a');
    expect(await inspector.mget(productListKey(), productKey(1), productKey(2))).toEqual(['list', 'one', 'two']);
  });

  it('overwrites a generation key of any type instead of failing', async () => {
    // Arrange
    await inspector.hset(CATALOG_GENERATION_KEY, 'f', 'v');

    // Act
    await invalidateOrThrow(redis, [productKey(2)]);

    // Assert
    expect(await inspector.type(CATALOG_GENERATION_KEY)).toBe('string');
    expect(await inspector.exists(productKey(2))).toBe(0);
  });

  it('rejects with the ioredis connection error and logs nothing itself when Redis is unreachable', async () => {
    // Arrange
    const downLog = recordingLog();
    const down = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, downLog));

    // Act
    const error = await rejectionOf(invalidateOrThrow(down, [productKey(1)]));

    // Assert
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: "Stream isn't writeable and enableOfflineQueue options is false" });
    expect(downLog.entries.filter((entry) => entry.message === CACHE_UNAVAILABLE_MESSAGE)).toEqual([]);
    expect(await inspector.mget(productListKey(), productKey(1))).toEqual(['list', 'one']);
    expect(await inspector.get(CATALOG_GENERATION_KEY)).toBeNull();
  });
});

describe('invalidateProductOrThrow', () => {
  it('removes the product key and the list key, keeps another product, replaces the generation', async () => {
    // Arrange
    await inspector.mset(productKey(7), 'seven', productKey(8), 'eight');

    // Act
    await invalidateProductOrThrow(redis, 7);

    // Assert
    expect(await inspector.exists(productKey(7), productListKey())).toBe(0);
    expect(await inspector.get(productKey(8))).toBe('eight');
    expect(await inspector.get(productKey(1))).toBe('one');
    expect(await inspector.get(CATALOG_GENERATION_KEY)).not.toBeNull();
  });

  it('rejects when Redis is unreachable and leaves keys untouched', async () => {
    // Arrange
    const down = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, recordingLog()));

    // Act
    const error = await rejectionOf(invalidateProductOrThrow(down, 1));

    // Assert
    expect(error).toBeInstanceOf(Error);
    expect(await inspector.mget(productListKey(), productKey(1))).toEqual(['list', 'one']);
  });
});

describe('invalidateProductListOrThrow', () => {
  it('removes only the list key, keeps product keys, replaces the generation', async () => {
    // Arrange
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');

    // Act
    await invalidateProductListOrThrow(redis);

    // Assert
    expect(await inspector.exists(productListKey())).toBe(0);
    expect(await inspector.mget(productKey(1), productKey(2))).toEqual(['one', 'two']);
    const token = await inspector.get(CATALOG_GENERATION_KEY);
    expect(token).not.toBeNull();
    expect(token).not.toBe('token-a');
  });

  it('rejects with the ioredis connection error when Redis is unreachable and leaves keys and generation untouched', async () => {
    // Arrange
    await inspector.set(CATALOG_GENERATION_KEY, 'token-a');
    const downLog = recordingLog();
    const down = track(createRedisClient(`redis://127.0.0.1:${await freePort()}/0`, downLog));

    // Act
    const error = await rejectionOf(invalidateProductListOrThrow(down));

    // Assert
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: "Stream isn't writeable and enableOfflineQueue options is false" });
    expect(downLog.entries.filter((entry) => entry.message === CACHE_UNAVAILABLE_MESSAGE)).toEqual([]);
    expect(await inspector.mget(productListKey(), productKey(1), productKey(2))).toEqual(['list', 'one', 'two']);
    expect(await inspector.get(CATALOG_GENERATION_KEY)).toBe('token-a');
  });
});

describe('per-command EXEC failure (EXEC succeeds, a queued command fails)', () => {
  const oom = new Error('OOM command not allowed');

  /** A never-connected client whose MULTI chain resolves exec() with one failed and one successful command. */
  function redisWithFailedCommand(): Redis {
    const stub = new Redis({ lazyConnect: true });
    track(stub);
    const chain = stub.multi();
    chain.exec = async () => [
      [oom, null],
      [null, 1],
    ];
    vi.spyOn(stub, 'multi').mockReturnValue(chain);
    return stub;
  }

  it('invalidateOrThrow rejects with exactly the failed command error', async () => {
    // Arrange
    const stub = redisWithFailedCommand();

    // Act
    const error = await rejectionOf(invalidateOrThrow(stub, [productKey(1)]));

    // Assert
    expect(error).toBe(oom);
  });

  it('invalidateProductListOrThrow rejects with exactly the failed command error', async () => {
    // Act
    const error = await rejectionOf(invalidateProductListOrThrow(redisWithFailedCommand()));

    // Assert
    expect(error).toBe(oom);
  });

  it('invalidate does not throw and warns once with the sanitized error shape', async () => {
    // Arrange
    const log = recordingLog();

    // Act
    await invalidate({ redis: redisWithFailedCommand(), log }, [productKey(1)]);

    // Assert
    expect(log.entries).toEqual([
      {
        context: {
          err: { name: 'Error', message: 'OOM command not allowed' },
          op: 'invalidate',
          keys: [productKey(1)],
        },
        message: CACHE_UNAVAILABLE_MESSAGE,
      },
    ]);
  });
});
