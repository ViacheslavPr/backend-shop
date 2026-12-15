/** The problem detail of every 429 RATE_LIMITED, and this error's message. */
export const RATE_LIMITED_DETAIL = 'Rate limit exceeded';

// Thrown by the rate limiter once a client is over its limit; it has already set Retry-After and x-ratelimit-*.
export class RateLimitedError extends Error {
  constructor() {
    super(RATE_LIMITED_DETAIL);
    this.name = 'RateLimitedError';
  }
}
