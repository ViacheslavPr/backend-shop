import { describe, expect, it } from 'vitest';
import { createTracker } from './index.ts';

describe('createTracker', () => {
  it('returns what it tracks and releases everything once, in opening order', () => {
    const released: string[] = [];
    const tracker = createTracker((item: string) => released.push(item));

    const first = tracker.track('a');
    tracker.track('b');
    tracker.releaseAll();
    tracker.releaseAll();

    expect([first, released]).toEqual(['a', ['a', 'b']]);
  });
});
