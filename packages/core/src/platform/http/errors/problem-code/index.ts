import { DOMAIN_ERROR_CODE } from '../../../../shared/errors/domain-error-code/index.ts';

/** The code of the 503 for an unavailable database. */
export const SERVICE_UNAVAILABLE_CODE = 'SERVICE_UNAVAILABLE';

/**
 * Every `code` a problem+json response can carry, by name: the domain errors, request validation, the key and token
 * checks, the rate limiter, the server errors, and Fastify's own client errors (their status phrase in upper snake case, see
 * classify-error). The OpenAPI operations list codes from here, so a typo fails tsc.
 */
export const PROBLEM_CODE = {
  ...DOMAIN_ERROR_CODE,
  validationFailed: 'VALIDATION_FAILED',
  unauthorized: 'UNAUTHORIZED',
  rateLimited: 'RATE_LIMITED',
  internal: 'INTERNAL',
  serviceUnavailable: SERVICE_UNAVAILABLE_CODE,
  badRequest: 'BAD_REQUEST',
  payloadTooLarge: 'PAYLOAD_TOO_LARGE',
  uriTooLong: 'URI_TOO_LONG',
  unsupportedMediaType: 'UNSUPPORTED_MEDIA_TYPE',
} as const;
