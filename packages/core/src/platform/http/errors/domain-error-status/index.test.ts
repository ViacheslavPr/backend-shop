import { describe, expect, it } from 'vitest';
import type { DomainErrorCode } from '@orders/core';
import { DOMAIN_ERROR_STATUS } from './index.ts';

describe('DOMAIN_ERROR_STATUS', () => {
  it('maps every domain code to exactly the planned HTTP status', () => {
    const expected: Record<DomainErrorCode, number> = {
      NOT_FOUND: 404,
      UNKNOWN_PRODUCTS: 422,
      IDEMPOTENCY_CONFLICT: 409,
      INVALID_STATUS_TRANSITION: 409,
      CONCURRENT_MODIFICATION: 409,
      EMAIL_TAKEN: 409,
      INVALID_CREDENTIALS: 401,
      INVALID_REFRESH_TOKEN: 401,
      REFRESH_TOKEN_REUSED: 401,
      INVALID_CURSOR: 400,
    };

    expect(DOMAIN_ERROR_STATUS).toEqual(expected);
  });
});
