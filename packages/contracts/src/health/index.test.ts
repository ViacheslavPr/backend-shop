import { describe, expect, it } from 'vitest';
import { ReadinessResponse } from '../index.ts';
import { issuesOf, parseOk } from '../testing/issues/index.ts';

// GET /ready (F7): Postgres is required, so status is 'ready' exactly when the database is up; Redis only reports.
describe('ReadinessResponse accepts', () => {
  it.each([
    ['both up', { status: 'ready', checks: { database: 'up', cache: 'up' } }],
    ['the cache down (Redis is optional)', { status: 'ready', checks: { database: 'up', cache: 'down' } }],
    ['the database down', { status: 'not_ready', checks: { database: 'down', cache: 'up' } }],
    ['both down', { status: 'not_ready', checks: { database: 'down', cache: 'down' } }],
  ] as const)('%s, unchanged', (_case, body) => {
    expect(parseOk(ReadinessResponse, body)).toEqual(body);
  });
});

describe('ReadinessResponse rejects', () => {
  const READY = { status: 'ready', checks: { database: 'up', cache: 'up' } } as const;

  it.each([
    ['status "ok" (the /health word)', { ...READY, status: 'ok' }, [{ code: 'invalid_value', path: ['status'] }]],
    [
      'database "unknown"',
      { ...READY, checks: { ...READY.checks, database: 'unknown' } },
      [{ code: 'invalid_value', path: ['checks', 'database'] }],
    ],
    [
      'cache as a boolean',
      { ...READY, checks: { ...READY.checks, cache: true } },
      [{ code: 'invalid_value', path: ['checks', 'cache'] }],
    ],
    [
      'a missing cache check',
      { status: 'ready', checks: { database: 'up' } },
      [{ code: 'invalid_value', path: ['checks', 'cache'] }],
    ],
    ['missing checks', { status: 'ready' }, [{ code: 'invalid_type', path: ['checks'] }]],
  ])('%s', (_case, body, issues) => {
    expect(issuesOf(ReadinessResponse, body)).toEqual(issues);
  });

  it('an empty object, reporting every missing field', () => {
    expect(issuesOf(ReadinessResponse, {})).toEqual([
      { code: 'invalid_type', path: ['checks'] },
      { code: 'invalid_value', path: ['status'] },
    ]);
  });

  it.each([
    ['"ready" while the database is down', { status: 'ready', checks: { database: 'down', cache: 'up' } }],
    ['"not_ready" while the database is up', { status: 'not_ready', checks: { database: 'up', cache: 'down' } }],
  ] as const)('a status that contradicts the database check: %s', (_case, body) => {
    expect(issuesOf(ReadinessResponse, body)).toEqual([{ code: 'custom', path: ['status'] }]);
  });
});
