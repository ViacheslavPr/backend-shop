import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { CACHE_UNAVAILABLE_MESSAGE } from '../cache-unavailable/index.ts';
import { CATALOG_GENERATION_KEY } from '../catalog-keys/index.ts';
import { toLoggableError } from '../../../../platform/cache/loggable-error/index.ts';
import type { CacheDeps } from '../../../../platform/cache/types.ts';

/**
 * Drops the given keys and replaces the catalog generation with a fresh random token atomically, so an
 * in-flight read-through that loaded before this call does not store its stale value. A unique token
 * (unlike a counter) cannot reappear after a Redis restart, so a reader's snapshot can never match again.
 * Redis failures are thrown to the caller; use {@link invalidate} where they must only be logged.
 */
export async function invalidateOrThrow(redis: Redis, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) {
    return;
  }
  await deleteAndRenewGeneration(redis, keys);
}

/** Fail-soft {@link invalidateOrThrow}: Redis failures are logged, never thrown. */
export async function invalidate(deps: CacheDeps, keys: readonly string[]): Promise<void> {
  try {
    await invalidateOrThrow(deps.redis, keys);
  } catch (error: unknown) {
    deps.log.warn({ err: toLoggableError(error), op: 'invalidate', keys }, CACHE_UNAVAILABLE_MESSAGE);
  }
}

async function deleteAndRenewGeneration(redis: Redis, keys: readonly string[]): Promise<void> {
  // exec() resolves to null only when a WATCHed key changed; no WATCH is used here, so null never occurs.
  const results = await redis
    .multi()
    .set(CATALOG_GENERATION_KEY, randomUUID())
    .del(...keys)
    .exec();
  // EXEC succeeds even when a queued command fails; such errors only show up in the per-command results.
  const failure = results?.find(([error]) => error !== null)?.[0];
  if (failure) {
    throw failure;
  }
}
