import { expect } from 'vitest';
import { Redis } from 'ioredis';
import type { CacheLog } from '../../platform/cache/types.ts';

export interface WarnEntry {
  readonly context: object;
  readonly message: string;
}

export interface RecordingLog extends CacheLog {
  readonly entries: readonly WarnEntry[];
}

/** A CacheLog that records every warn call, so tests assert the exact context and message. */
export function recordingLog(): RecordingLog {
  const entries: WarnEntry[] = [];
  return {
    entries,
    warn(context: object, message: string): void {
      entries.push({ context, message });
    },
  };
}

/** Resolves once the client is connected: createRedisClient disables the offline queue, so early commands would fail. */
export async function waitReady(redis: Redis): Promise<void> {
  if (redis.status === 'ready') {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    redis.once('ready', resolve);
    redis.once('end', () => reject(new Error('Redis client ended before it became ready')));
  });
}

/** A plain ioredis client (default options) for arranging and inspecting Redis state in tests. */
export function plainClient(url: string): Redis {
  return new Redis(url);
}

/** Returns whatever the operation rejected with; fails if it resolved. */
export async function rejectionOf(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the operation to be rejected, but it succeeded');
}

/** The only shape allowed in a logged error: no `command`/`args` (they would leak cached values). */
export const SANITIZED_ERROR = { name: expect.any(String), message: expect.any(String) } as const;
