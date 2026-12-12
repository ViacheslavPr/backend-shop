import type { DomainErrorCode } from '../../../../shared/errors/types.ts';
import { BAD_REQUEST, CONFLICT, NOT_FOUND, UNAUTHORIZED, UNPROCESSABLE_ENTITY } from '../../request/status/index.ts';

// Exhaustive on purpose: a new DomainErrorCode fails compilation until it gets a status here.
export const DOMAIN_ERROR_STATUS: Readonly<Record<DomainErrorCode, number>> = {
  NOT_FOUND,
  UNKNOWN_PRODUCTS: UNPROCESSABLE_ENTITY,
  IDEMPOTENCY_CONFLICT: CONFLICT,
  INVALID_STATUS_TRANSITION: CONFLICT,
  CONCURRENT_MODIFICATION: CONFLICT,
  EMAIL_TAKEN: CONFLICT,
  INVALID_CREDENTIALS: UNAUTHORIZED,
  INVALID_REFRESH_TOKEN: UNAUTHORIZED,
  REFRESH_TOKEN_REUSED: UNAUTHORIZED,
  INVALID_CURSOR: BAD_REQUEST,
};
