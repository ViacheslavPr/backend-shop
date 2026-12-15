import { describe, expect, it } from 'vitest';
import {
  captureOtherDatabaseFailures,
  captureUnavailableDatabaseFailures,
} from '../../../../testing/db/db-failures/index.ts';
import {
  DATABASE_UNAVAILABLE_DETAIL,
  DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS,
  INTERNAL_PROBLEM,
  classifyError,
} from './index.ts';
import { SERVICE_UNAVAILABLE_CODE } from '../problem-code/index.ts';
import { RATE_LIMITED_DETAIL, RateLimitedError } from '../rate-limited-error/index.ts';

const UNAVAILABLE = await captureUnavailableDatabaseFailures();
const OTHER = await captureOtherDatabaseFailures();

describe('the 503 for an unavailable database', () => {
  it('answers code SERVICE_UNAVAILABLE with detail "Database unavailable" (pinned here once)', () => {
    expect([SERVICE_UNAVAILABLE_CODE, DATABASE_UNAVAILABLE_DETAIL]).toEqual([
      'SERVICE_UNAVAILABLE',
      'Database unavailable',
    ]);
  });
});

describe('classifyError: database unavailable', () => {
  it.each(UNAVAILABLE)('maps $name to 503 SERVICE_UNAVAILABLE with Retry-After and no driver detail', ({ error }) => {
    expect(classifyError(error)).toStrictEqual({
      status: 503,
      code: SERVICE_UNAVAILABLE_CODE,
      detail: DATABASE_UNAVAILABLE_DETAIL,
      headers: { 'retry-after': String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS) },
    });
  });

  it.each(OTHER)('keeps $name a 500 INTERNAL: the database answered, so retrying would not help', ({ error }) => {
    expect(classifyError(error)).toBe(INTERNAL_PROBLEM);
    expect(INTERNAL_PROBLEM).toStrictEqual({ status: 500, code: 'INTERNAL' });
  });
});

describe('classifyError: rate limited', () => {
  it('maps a RateLimitedError to 429 RATE_LIMITED with the fixed detail and no headers of its own (the limiter set them)', () => {
    expect(classifyError(new RateLimitedError())).toStrictEqual({
      status: 429,
      code: 'RATE_LIMITED',
      detail: RATE_LIMITED_DETAIL,
    });
  });
});
