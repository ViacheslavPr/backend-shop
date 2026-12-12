import type { RequestValidationIssue } from '../../types.ts';

export class RequestValidationError extends Error {
  readonly issues: readonly RequestValidationIssue[];

  constructor(issues: readonly RequestValidationIssue[]) {
    super('Request validation failed');
    this.name = 'RequestValidationError';
    this.issues = issues;
  }
}
