import type { Tracker } from '../types.ts';

/** Remembers what a test opened (clients, processes) so one afterEach releases all of it, in opening order. */
export function createTracker<T>(release: (item: T) => void): Tracker<T> {
  const opened: T[] = [];
  return {
    track(item: T): T {
      opened.push(item);
      return item;
    },
    releaseAll(): void {
      for (const item of opened.splice(0)) release(item);
    },
  };
}
