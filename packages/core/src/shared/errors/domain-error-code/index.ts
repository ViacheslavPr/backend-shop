/** The stable code of every domain error, by name: the error classes and DomainErrorCode both derive from it. */
export const DOMAIN_ERROR_CODE = {
  notFound: 'NOT_FOUND',
  unknownProducts: 'UNKNOWN_PRODUCTS',
  idempotencyConflict: 'IDEMPOTENCY_CONFLICT',
  invalidStatusTransition: 'INVALID_STATUS_TRANSITION',
  concurrentModification: 'CONCURRENT_MODIFICATION',
  emailTaken: 'EMAIL_TAKEN',
  invalidCredentials: 'INVALID_CREDENTIALS',
  invalidRefreshToken: 'INVALID_REFRESH_TOKEN',
  refreshTokenReused: 'REFRESH_TOKEN_REUSED',
  invalidCursor: 'INVALID_CURSOR',
} as const;
