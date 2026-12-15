import { describe, expect, it } from 'vitest';
import { RATE_LIMITED_DETAIL, RateLimitedError } from './index.ts';

describe('RateLimitedError class', () => {
  it('is an Error named RateLimitedError whose message is the fixed detail of every 429', () => {
    const error = new RateLimitedError();

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RateLimitedError');
    expect(error.message).toBe('Rate limit exceeded');
    expect(RATE_LIMITED_DETAIL).toBe('Rate limit exceeded');
  });
});
