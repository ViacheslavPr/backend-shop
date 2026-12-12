import { describe, expect, it } from 'vitest';
import { TEST_POLL_MS } from '../timeouts/index.ts';
import { timed } from './index.ts';

describe('timed', () => {
  it('returns what the operation resolved with and at least the time it waited', async () => {
    const { result, elapsedMs } = await timed(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
      return 'done';
    });

    expect(result).toBe('done');
    // A timer may fire up to 1 ms early on a millisecond clock.
    expect(elapsedMs).toBeGreaterThanOrEqual(TEST_POLL_MS - 1);
  });
});
