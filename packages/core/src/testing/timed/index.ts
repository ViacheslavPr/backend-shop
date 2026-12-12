import type { Timed } from '../types.ts';

/** Runs the operation and reports how long it took, so a test can bound it by the operation's own timeout. */
export async function timed<T>(operation: () => Promise<T>): Promise<Timed<T>> {
  const startedAt = performance.now();
  const result = await operation();
  return { result, elapsedMs: performance.now() - startedAt };
}
