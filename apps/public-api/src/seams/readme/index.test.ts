import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SLOW_QUERY_MS, DEFAULT_SLOW_REDIS_MS, HTTP_SHUTDOWN_TIMEOUT_MS } from '@orders/core/http';
import { compareReadmeWithRoutes, compareReadmeWithSchema, readmeDefaults } from '@orders/core/testing';
import {
  DEFAULT_CREDENTIALS_RATE_LIMIT_MAX,
  DEFAULT_PORT,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_SESSION_RATE_LIMIT_MAX,
  EnvSchema,
} from '../../config/index.ts';
import { PUBLIC_API_OPERATIONS, UNDOCUMENTED_ROUTES } from '../../routes/operations/index.ts';

// The README's Configuration table and the config schema cannot drift: same variables, and the defaults the code
// names as constants are the ones the README states. Its Endpoints table lists exactly the routes the app serves.
const README = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');

describe('README against config and routes', () => {
  it('documents exactly the variables EnvSchema reads, no more and no fewer', () => {
    expect(compareReadmeWithSchema(README, EnvSchema)).toEqual({ undocumented: [], stale: [] });
  });

  it.each([
    ['PORT', DEFAULT_PORT],
    ['SHUTDOWN_TIMEOUT_MS', HTTP_SHUTDOWN_TIMEOUT_MS],
    ['RATE_LIMIT_MAX', DEFAULT_RATE_LIMIT_MAX],
    ['RATE_LIMIT_CREDENTIALS_MAX', DEFAULT_CREDENTIALS_RATE_LIMIT_MAX],
    ['RATE_LIMIT_SESSION_MAX', DEFAULT_SESSION_RATE_LIMIT_MAX],
    ['SLOW_QUERY_MS', DEFAULT_SLOW_QUERY_MS],
    ['SLOW_REDIS_MS', DEFAULT_SLOW_REDIS_MS],
  ])('states the code default of %s', (name, value) => {
    expect(readmeDefaults(README)[name]).toBe(String(value));
  });

  it('lists exactly the routes the app serves: its operations, liveness and the API documents', () => {
    const served = [...PUBLIC_API_OPERATIONS.map((spec) => `${spec.method} ${spec.path}`), ...UNDOCUMENTED_ROUTES];

    expect(compareReadmeWithRoutes(README, served)).toEqual({ undocumented: [], stale: [] });
  });
});
