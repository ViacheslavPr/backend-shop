import { describe, expect, it } from 'vitest';
import { RequestValidationError, VALIDATION_FAILED_DETAIL } from './index.ts';

describe('RequestValidationError', () => {
  it('carries the issues and the one validation detail, "Request validation failed" (pinned here once)', () => {
    const issues = [{ path: ['body', 'name'], message: 'Required' }];

    const error = new RequestValidationError(issues);

    expect(VALIDATION_FAILED_DETAIL).toBe('Request validation failed');
    expect([error.name, error.message, error.issues]).toEqual([
      'RequestValidationError',
      VALIDATION_FAILED_DETAIL,
      issues,
    ]);
  });
});
