import { describe, expect, it } from 'vitest';
import { rejectionOf } from '../rejection-of/index.ts';
import { withTimeout } from './index.ts';

const SHORT_TIMEOUT_MS = 30;

describe('withTimeout', () => {
  it('resolves with the promise when it settles in time', async () => {
    expect(await withTimeout(Promise.resolve(7), SHORT_TIMEOUT_MS, 'seven')).toBe(7);
  });

  it('rejects with "timeout waiting for <what>", or with the error the factory builds', async () => {
    const never = new Promise<never>(() => undefined);
    const custom = new Error('custom');

    const named = await rejectionOf(withTimeout(never, SHORT_TIMEOUT_MS, 'the exit'));
    const built = await rejectionOf(withTimeout(never, SHORT_TIMEOUT_MS, () => custom));

    expect([named, built]).toEqual([new Error('timeout waiting for the exit'), custom]);
  });
});
