import { describe, expect, it } from 'vitest';
import { rejectionOf } from './index.ts';

describe('rejectionOf', () => {
  it('returns the rejection reason', async () => {
    const reason = new RangeError('boom');

    expect(await rejectionOf(Promise.reject(reason))).toBe(reason);
  });

  it('fails when the operation resolves', async () => {
    const error = await rejectionOf(rejectionOf(Promise.resolve(42)));

    expect(error).toEqual(new Error('Expected the operation to be rejected, but it succeeded'));
  });
});
