import type { DomainErrorCode } from '../../../../shared/errors/types.ts';

// Exhaustive on purpose: a new DomainErrorCode fails compilation until it gets a status here.
export const DOMAIN_ERROR_STATUS: Readonly<Record<DomainErrorCode, number>> = {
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
