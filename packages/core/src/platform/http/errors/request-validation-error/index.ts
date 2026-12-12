import type { RequestValidationIssue } from '../../types.ts';

/** The problem detail of every 400 VALIDATION_FAILED, and this error's message. */
export const VALIDATION_FAILED_DETAIL = 'Request validation failed';

export class RequestValidationError extends Error {
  readonly issues: readonly RequestValidationIssue[];

  constructor(issues: readonly RequestValidationIssue[]) {
    super(VALIDATION_FAILED_DETAIL);
    this.name = 'RequestValidationError';
    this.issues = issues;
  }
}
