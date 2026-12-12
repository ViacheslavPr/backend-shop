import { describe, expect, it } from 'vitest';
import { ProblemDetails } from '../../index.ts';
import { issuesOf, parseOk } from '../../testing/issues/index.ts';

const MINIMAL = { type: 'about:blank', title: 'Not Found', status: 404, requestId: '0b6f1c2e' } as const;

describe('ProblemDetails (RFC 9457)', () => {
  it('accepts the minimal problem unchanged', () => {
    expect(parseOk(ProblemDetails, MINIMAL)).toEqual(MINIMAL);
  });

  it('accepts a full problem with detail, instance, code, requestId and details unchanged', () => {
    const problem = {
      type: 'https://orders.example/problems/idempotency-conflict',
      title: 'Idempotency conflict',
      status: 409,
      detail: 'Idempotency-Key was already used with a different request body',
      instance: '/orders',
      code: 'IDEMPOTENCY_CONFLICT',
      requestId: '0b6f1c2e',
      details: { entity: 'order', productIds: [1, 2], nested: { a: null } },
    };

    expect(parseOk(ProblemDetails, problem)).toEqual(problem);
  });

  it.each([
    ['400 (min)', 400],
    ['599 (max)', 599],
  ])('accepts status %s', (_case, status) => {
    expect(parseOk(ProblemDetails, { ...MINIMAL, status }).status).toBe(status);
  });

  it.each([
    ['399', 399, 'too_small'],
    ['200', 200, 'too_small'],
    ['600', 600, 'too_big'],
    ['a float', 404.5, 'invalid_type'],
    ['a numeric string', '404', 'invalid_type'],
  ])('rejects status %s', (_case, status, code) => {
    expect(issuesOf(ProblemDetails, { ...MINIMAL, status })).toEqual([{ code, path: ['status'] }]);
  });

  it.each([['detail'], ['instance'], ['code']])('rejects a non-string optional %s', (field) => {
    expect(issuesOf(ProblemDetails, { ...MINIMAL, [field]: 1 })).toEqual([{ code: 'invalid_type', path: [field] }]);
  });

  it('reports every missing required field of an empty object', () => {
    expect(issuesOf(ProblemDetails, {})).toEqual([
      { code: 'invalid_type', path: ['requestId'] },
      { code: 'invalid_type', path: ['status'] },
      { code: 'invalid_type', path: ['title'] },
      { code: 'invalid_type', path: ['type'] },
    ]);
  });

  it('accepts a problem with an empty details object unchanged', () => {
    const problem = { ...MINIMAL, details: {} };

    expect(parseOk(ProblemDetails, problem)).toEqual(problem);
  });

  it('accepts a problem without details (details is optional)', () => {
    expect(parseOk(ProblemDetails, MINIMAL)).not.toHaveProperty('details');
  });

  it('rejects a problem without requestId', () => {
    const { requestId: _omitted, ...withoutRequestId } = MINIMAL;

    expect(issuesOf(ProblemDetails, withoutRequestId)).toEqual([{ code: 'invalid_type', path: ['requestId'] }]);
  });

  it('accepts a one-character requestId (shortest valid)', () => {
    expect(parseOk(ProblemDetails, { ...MINIMAL, requestId: 'x' }).requestId).toBe('x');
  });

  it('rejects an empty requestId', () => {
    expect(issuesOf(ProblemDetails, { ...MINIMAL, requestId: '' })).toEqual([
      { code: 'too_small', path: ['requestId'] },
    ]);
  });

  it.each([
    ['a number', 1],
    ['null', null],
  ])('rejects requestId that is %s', (_case, requestId) => {
    expect(issuesOf(ProblemDetails, { ...MINIMAL, requestId })).toEqual([
      { code: 'invalid_type', path: ['requestId'] },
    ]);
  });

  it.each([
    ['a string', 'entity'],
    ['an array', [{ entity: 'order' }]],
    ['an empty array', []],
    ['null', null],
    ['a number', 1],
  ])('rejects details that is %s', (_case, details) => {
    expect(issuesOf(ProblemDetails, { ...MINIMAL, details })).toEqual([
      { code: 'invalid_type', path: ['details'] },
    ]);
  });
});
