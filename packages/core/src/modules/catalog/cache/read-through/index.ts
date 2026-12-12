import type { z } from 'zod';
import { CACHE_UNAVAILABLE_MESSAGE } from '../cache-unavailable/index.ts';
import { CATALOG_GENERATION_KEY } from '../catalog-keys/index.ts';
import { toLoggableError } from '../../../../platform/cache/loggable-error/index.ts';
import type { CacheDeps } from '../../../../platform/cache/types.ts';
import type { Decoded, PendingWrite, ReadThroughSpec, Snapshot } from '../../types.ts';

/** Generation token of a catalog that was never invalidated (key absent); real tokens are never empty. */
const ABSENT_GENERATION = '';
const NOT_DECODED = { ok: false } as const;

// Stores the value only if no invalidation happened since the read: otherwise the loaded value may be stale.
const SET_IF_GENERATION_UNCHANGED = `
local current = redis.call('GET', KEYS[1]) or '${ABSENT_GENERATION}'
if current ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return 1
`;

/** Cache-aside read: serves a valid cached entry, otherwise loads and stores it. Redis failures never throw. */
export async function readThrough<T>(deps: CacheDeps, spec: ReadThroughSpec<T>): Promise<T> {
  const snapshot = await readSnapshot(deps, spec.key);
  if (snapshot === undefined) {
    return spec.load();
  }
  const cached = await lookupEntry(deps, spec, snapshot.entry);
  if (cached.ok) {
    return cached.value;
  }
  const value = await spec.load();
  await storeIfGenerationUnchanged(deps, spec, { generation: snapshot.generation, value });
  return value;
}

async function readSnapshot(deps: CacheDeps, key: string): Promise<Snapshot | undefined> {
  try {
    const [generation, entry] = await deps.redis.mget(CATALOG_GENERATION_KEY, key);
    return { generation: generation ?? ABSENT_GENERATION, entry: entry ?? null };
  } catch (error: unknown) {
    deps.log.warn({ err: toLoggableError(error), op: 'read', key }, CACHE_UNAVAILABLE_MESSAGE);
    return undefined;
  }
}

/** Decodes the cached entry; a corrupt one is reported and removed so it cannot outlive a failing load. */
async function lookupEntry<T>(deps: CacheDeps, spec: ReadThroughSpec<T>, entry: string | null): Promise<Decoded<T>> {
  if (entry === null) {
    return NOT_DECODED;
  }
  const decoded = parseWithSchema(spec.schema, entry);
  if (!decoded.ok) {
    deps.log.warn({ op: 'decode', key: spec.key }, 'cache entry invalid');
    await deleteCorruptEntry(deps, spec.key);
  }
  return decoded;
}

async function deleteCorruptEntry(deps: CacheDeps, key: string): Promise<void> {
  try {
    await deps.redis.del(key);
  } catch (error: unknown) {
    deps.log.warn({ err: toLoggableError(error), op: 'delete', key }, CACHE_UNAVAILABLE_MESSAGE);
  }
}

function parseWithSchema<T>(schema: z.ZodType<T>, entry: string): Decoded<T> {
  const json = parseJson(entry);
  if (!json.ok) {
    return NOT_DECODED;
  }
  const parsed = schema.safeParse(json.value);
  return parsed.success ? { ok: true, value: parsed.data } : NOT_DECODED;
}

function parseJson(text: string): Decoded<unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    // Corrupt text is an expected cache state: the caller warns and treats it as a miss.
    return NOT_DECODED;
  }
}

async function storeIfGenerationUnchanged<T>(
  deps: CacheDeps,
  spec: ReadThroughSpec<T>,
  write: PendingWrite<T>,
): Promise<void> {
  try {
    const keys = [CATALOG_GENERATION_KEY, spec.key];
    await deps.redis.eval(
      SET_IF_GENERATION_UNCHANGED,
      keys.length,
      ...keys,
      write.generation,
      JSON.stringify(write.value),
      spec.ttlSeconds,
    );
  } catch (error: unknown) {
    deps.log.warn({ err: toLoggableError(error), op: 'write', key: spec.key }, CACHE_UNAVAILABLE_MESSAGE);
  }
}
