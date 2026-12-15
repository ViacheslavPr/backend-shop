import { describe, expect, it } from 'vitest';
import { rejectionOf } from '../rejection-of/index.ts';
import { pollFor, waitUntil } from './index.ts';

const SHORT_TIMEOUT_MS = 50;

describe('pollFor / waitUntil', () => {
  it('pollFor returns the first value that is not undefined, polling until it appears', async () => {
    let calls = 0;

    const value = await pollFor(() => (++calls < 3 ? undefined : `after ${String(calls)}`), {
      timeoutMs: 1_000,
      what: 'x',
    });

    expect([value, calls]).toEqual(['after 3', 3]);
  });

  it('waitUntil fails at the deadline with the default message naming what it waited for', async () => {
    const error = await rejectionOf(waitUntil(() => false, { timeoutMs: SHORT_TIMEOUT_MS, what: 'the moon' }));

    expect(error).toEqual(new Error(`timed out after ${String(SHORT_TIMEOUT_MS)} ms waiting for the moon`));
  });

  it('throws the given timeoutError instead, and an error thrown by the check itself as is', async () => {
    const custom = new Error('custom');
    const fromCheck = new Error('from check');

    const timedOut = await rejectionOf(
      waitUntil(() => false, { timeoutMs: SHORT_TIMEOUT_MS, what: 'x', timeoutError: () => custom }),
    );
    const thrown = await rejectionOf(
      waitUntil(
        () => {
          throw fromCheck;
        },
        { timeoutMs: SHORT_TIMEOUT_MS, what: 'x' },
      ),
    );

    expect([timedOut, thrown]).toEqual([custom, fromCheck]);
  });
});
