import { describe, expect, it } from 'vitest';
import { REQUEST_ID_HEADER } from '../../../platform/http/app/request-id/index.ts';
import { TRANSPORT_HEADERS, allowedHeaders, codeViolations } from './index.ts';

// The checks that need a live exchange (status, headers, body, unrouted answers) are covered through the guard in
// openapi-guard/index.test.ts; these are the two pure rules underneath.

const LABEL = 'POST /things -> 409';
const EXAMPLES = { IDEMPOTENCY_CONFLICT: {}, VALIDATION_FAILED: {} };

describe('codeViolations', () => {
  it('accepts a problem whose code has an example for its status', () => {
    expect(codeViolations(LABEL, EXAMPLES, { code: 'IDEMPOTENCY_CONFLICT' })).toEqual([]);
  });

  it('names a code the status does not list', () => {
    expect(codeViolations(LABEL, EXAMPLES, { code: 'NOT_FOUND' })).toEqual([
      `${LABEL}: code NOT_FOUND is not documented for this status`,
    ]);
  });

  it('names a problem without a code, listing the documented ones', () => {
    expect(codeViolations(LABEL, EXAMPLES, { title: 'x' })).toEqual([
      `${LABEL}: problem without code (documented: IDEMPOTENCY_CONFLICT, VALIDATION_FAILED)`,
    ]);
  });

  it('checks nothing when the response keys no example by code', () => {
    expect([codeViolations(LABEL, undefined, {}), codeViolations(LABEL, {}, {})]).toEqual([[], []]);
  });
});

describe('allowedHeaders', () => {
  it('allows content-type only beside a documented body, plus the documented headers', () => {
    const headers = { [REQUEST_ID_HEADER]: { schema: {} } };

    expect(allowedHeaders({ description: 'no body', headers })).toEqual(['connection', REQUEST_ID_HEADER]);
    expect(allowedHeaders({ description: 'body', content: {}, headers })).toEqual([
      ...TRANSPORT_HEADERS,
      REQUEST_ID_HEADER,
    ]);
  });
});
