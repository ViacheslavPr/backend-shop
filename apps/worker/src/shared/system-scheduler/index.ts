import type { TickScheduler } from '../../types.ts';

/** The real timer behind every schedule: tests pass a manual scheduler instead. */
export const systemScheduler: TickScheduler = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};
