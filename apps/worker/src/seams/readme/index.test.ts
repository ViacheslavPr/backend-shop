import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SLOW_QUERY_MS, DEFAULT_SLOW_REDIS_MS } from '@orders/core/process';
import { compareReadmeWithSchema, readmeDefaults } from '@orders/core/testing';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
  DEFAULT_OUTBOX_RETENTION_HOURS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  EnvSchema,
} from '../../config/index.ts';

// The README's Configuration table and the config schema cannot drift: same variables, and the defaults the code
// names as constants are the ones the README states.
const README = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');

describe('README and config', () => {
  it('documents exactly the variables EnvSchema reads, no more and no fewer', () => {
    expect(compareReadmeWithSchema(README, EnvSchema)).toEqual({ undocumented: [], stale: [] });
  });

  it.each([
    ['POLL_INTERVAL_MS', DEFAULT_POLL_INTERVAL_MS],
    ['BATCH_SIZE', DEFAULT_BATCH_SIZE],
    ['MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS],
    ['SHUTDOWN_TIMEOUT_MS', DEFAULT_SHUTDOWN_TIMEOUT_MS],
    ['OUTBOX_RETENTION_HOURS', DEFAULT_OUTBOX_RETENTION_HOURS],
    ['OUTBOX_CLEANUP_INTERVAL_MS', DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS],
    ['SLOW_QUERY_MS', DEFAULT_SLOW_QUERY_MS],
    ['SLOW_REDIS_MS', DEFAULT_SLOW_REDIS_MS],
  ])('states the code default of %s', (name, value) => {
    expect(readmeDefaults(README)[name]).toBe(String(value));
  });
});
