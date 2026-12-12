import { describe, expect, it } from 'vitest';
import { captureOtherDatabaseFailures, captureUnavailableDatabaseFailures } from '../../../../testing/db/db-failures/index.ts';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS, INTERNAL_PROBLEM, classifyError } from './index.ts';

const UNAVAILABLE = await captureUnavailableDatabaseFailures();
const OTHER = await captureOtherDatabaseFailures();

describe('classifyError: database unavailable', () => {
  it.each(UNAVAILABLE)('maps $name to 503 SERVICE_UNAVAILABLE with Retry-After and no driver detail', ({ error }) => {
    expect(classifyError(error)).toStrictEqual({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      detail: 'Database unavailable',
      headers: { 'retry-after': String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS) },
    });
  });

  it.each(OTHER)('keeps $name a 500 INTERNAL: the database answered, so retrying would not help', ({ error }) => {
    expect(classifyError(error)).toBe(INTERNAL_PROBLEM);
    expect(INTERNAL_PROBLEM).toStrictEqual({ status: 500, code: 'INTERNAL' });
  });
});
