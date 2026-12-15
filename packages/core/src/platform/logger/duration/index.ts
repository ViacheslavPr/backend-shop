import type { ElapsedMs } from '../types.ts';

/** Starts a monotonic timer (not the wall clock, which may jump); the returned function reads it in whole ms. */
export function startTimer(): ElapsedMs {
  const startedAt = performance.now();
  return () => Math.round(performance.now() - startedAt);
}
