import { describe, expect, it } from 'vitest';
import { DOMAIN_ERROR_CODE } from '../../../../shared/errors/domain-error-code/index.ts';
import { problemTitle } from '../problem/index.ts';
import { toProblemCode } from '../classify-error/index.ts';
import { BAD_REQUEST, PAYLOAD_TOO_LARGE, UNSUPPORTED_MEDIA_TYPE, URI_TOO_LONG } from '../../request/status/index.ts';
import { PROBLEM_CODE } from './index.ts';

describe('PROBLEM_CODE: every code a problem response can carry', () => {
  it('holds every domain error code under its own name', () => {
    expect(Object.entries(PROBLEM_CODE)).toEqual(expect.arrayContaining(Object.entries(DOMAIN_ERROR_CODE)));
  });

  it.each([
    ['badRequest', BAD_REQUEST],
    ['payloadTooLarge', PAYLOAD_TOO_LARGE],
    ['uriTooLong', URI_TOO_LONG],
    ['unsupportedMediaType', UNSUPPORTED_MEDIA_TYPE],
  ] as const)('%s is the code the error handler derives from status %i', (name, status) => {
    expect(PROBLEM_CODE[name]).toBe(toProblemCode(problemTitle(status)));
  });

  it('lists exactly these codes, each once', () => {
    expect(Object.values(PROBLEM_CODE).toSorted()).toEqual([
      'BAD_REQUEST',
      'CONCURRENT_MODIFICATION',
      'EMAIL_TAKEN',
      'IDEMPOTENCY_CONFLICT',
      'INTERNAL',
      'INVALID_CREDENTIALS',
      'INVALID_CURSOR',
      'INVALID_REFRESH_TOKEN',
      'INVALID_STATUS_TRANSITION',
      'NOT_FOUND',
      'PAYLOAD_TOO_LARGE',
      'RATE_LIMITED',
      'REFRESH_TOKEN_REUSED',
      'SERVICE_UNAVAILABLE',
      'UNAUTHORIZED',
      'UNKNOWN_PRODUCTS',
      'UNSUPPORTED_MEDIA_TYPE',
      'URI_TOO_LONG',
      'VALIDATION_FAILED',
    ]);
  });
});
