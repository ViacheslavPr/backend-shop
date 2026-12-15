import { describe, expect, it } from 'vitest';
import { fulfilled, fulfilledValue, rejectionReason, rejections, settlesWithin } from './index.ts';
import { TEST_POLL_MS } from '../timeouts/index.ts';

// Pure helpers over settled contenders: no database, so each case states the full input and the full answer.

const REASON = new Error('contender lost the race');
const SECOND_REASON = new Error('contender hit the unique index');
const MIXED: readonly PromiseSettledResult<string>[] = [
  { status: 'fulfilled', value: 'first' },
  { status: 'rejected', reason: REASON },
  { status: 'fulfilled', value: 'second' },
  { status: 'rejected', reason: SECOND_REASON },
];

describe('rejectionReason', () => {
  it('returns the reason of a rejected result', () => {
    expect(rejectionReason({ status: 'rejected', reason: REASON })).toBe(REASON);
  });

  it('fails on a fulfilled result, naming its status', () => {
    expect(() => rejectionReason({ status: 'fulfilled', value: 'won' })).toThrow(
      new Error('Expected a rejected contender, got fulfilled'),
    );
  });

  it('fails on a missing result', () => {
    expect(() => rejectionReason(undefined)).toThrow(new Error('Expected a rejected contender, got nothing'));
  });
});

describe('fulfilledValue', () => {
  it('returns the value of a fulfilled result', () => {
    expect(fulfilledValue({ status: 'fulfilled', value: 'won' })).toBe('won');
  });

  it('fails on a rejected result, naming its status', () => {
    expect(() => fulfilledValue({ status: 'rejected', reason: REASON })).toThrow(
      new Error('Expected a fulfilled contender, got rejected'),
    );
  });

  it('fails on a missing result', () => {
    expect(() => fulfilledValue(undefined)).toThrow(new Error('Expected a fulfilled contender, got nothing'));
  });
});

describe('fulfilled', () => {
  it('returns the fulfilled values in order, skipping rejections', () => {
    expect(fulfilled(MIXED)).toEqual(['first', 'second']);
  });

  it('returns no values when every result was rejected', () => {
    expect(fulfilled([{ status: 'rejected', reason: REASON }])).toEqual([]);
  });
});

describe('rejections', () => {
  it('returns the rejection reasons in order, skipping fulfilled results', () => {
    const reasons = rejections(MIXED);

    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toBe(REASON);
    expect(reasons[1]).toBe(SECOND_REASON);
  });

  it('returns no reasons when every result was fulfilled', () => {
    expect(rejections([{ status: 'fulfilled', value: 'won' }])).toEqual([]);
  });
});

describe('settlesWithin', () => {
  it("answers 'settled' for a promise that resolves in time", async () => {
    expect(await settlesWithin(Promise.resolve('done'), TEST_POLL_MS)).toBe('settled');
  });

  it("answers 'settled' for a promise that rejects in time, without rethrowing its reason", async () => {
    const rejected = Promise.reject(REASON);

    expect(await settlesWithin(rejected, TEST_POLL_MS)).toBe('settled');
    await expect(rejected).rejects.toBe(REASON);
  });

  it("answers 'still pending' for a promise that does not settle in time and leaves it pending", async () => {
    let settle: (value: string) => void = () => undefined;
    const pending = new Promise<string>((resolve) => {
      settle = resolve;
    });

    const answer = await settlesWithin(pending, TEST_POLL_MS);
    settle('late');

    expect(answer).toBe('still pending');
    expect(await pending).toBe('late');
  });
});
