import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REDIS_COMMAND_TIMEOUT_MS } from '@orders/core';
import { DEFAULT_SLOW_QUERY_MS, DEFAULT_SLOW_REDIS_MS } from '@orders/core/process';
import {
  FAKE_REDIS_URL,
  INVALID_ENV_HEADER,
  LOCAL_REDIS_URL,
  configErrorMessage as configErrorMessageOf,
  readEnvExample,
} from '@orders/core/testing';
import type { TestEnv } from '@orders/core/testing';
import { BATCH_TRANSACTION_TIMEOUT_MS } from '../outbox/processing/process-batch/index.ts';
import { MAX_RETRY_DELAY_SECONDS, RETRY_BASE_DELAY_SECONDS } from '../outbox/store/mark-event/index.ts';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
  DEFAULT_OUTBOX_RETENTION_HOURS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  MAX_BATCH_SIZE,
  loadConfig,
} from './index.ts';

const DB_URL = 'postgresql://u:secret-pass@127.0.0.1:5433/orders_test';
const BASE = { DATABASE_URL: DB_URL, REDIS_URL: FAKE_REDIS_URL };

function configErrorMessage(env: TestEnv): string {
  return configErrorMessageOf(() => loadConfig(env));
}

describe('loadConfig defaults', () => {
  it('the defaults are a 1 s poll, batches of 50, 10 attempts, a week of retention and an hourly cleanup', () => {
    expect([
      DEFAULT_POLL_INTERVAL_MS,
      DEFAULT_BATCH_SIZE,
      DEFAULT_MAX_ATTEMPTS,
      DEFAULT_OUTBOX_RETENTION_HOURS,
      DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
    ]).toEqual([1000, 50, 10, 168, 3_600_000]);
  });

  it('applies defaults when only DATABASE_URL and REDIS_URL are set', () => {
    expect(loadConfig(BASE)).toEqual({
      databaseUrl: DB_URL,
      redisUrl: FAKE_REDIS_URL,
      logLevel: undefined,
      shutdownTimeoutMs: DEFAULT_SHUTDOWN_TIMEOUT_MS,
      slowQueryMs: DEFAULT_SLOW_QUERY_MS,
      slowRedisMs: DEFAULT_SLOW_REDIS_MS,
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      batchSize: DEFAULT_BATCH_SIZE,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      outboxRetentionHours: DEFAULT_OUTBOX_RETENTION_HOURS,
      outboxCleanupIntervalMs: DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
    });
  });

  it('reads every variable when all are set', () => {
    expect(
      loadConfig({
        ...BASE,
        LOG_LEVEL: 'debug',
        SHUTDOWN_TIMEOUT_MS: '5000',
        SLOW_QUERY_MS: '500',
        SLOW_REDIS_MS: '0',
        POLL_INTERVAL_MS: '250',
        BATCH_SIZE: '7',
        MAX_ATTEMPTS: '3',
        OUTBOX_RETENTION_HOURS: '24',
        OUTBOX_CLEANUP_INTERVAL_MS: '120000',
      }),
    ).toEqual({
      databaseUrl: DB_URL,
      redisUrl: FAKE_REDIS_URL,
      logLevel: 'debug',
      shutdownTimeoutMs: 5000,
      slowQueryMs: 500,
      slowRedisMs: 0,
      pollIntervalMs: 250,
      batchSize: 7,
      maxAttempts: 3,
      outboxRetentionHours: 24,
      outboxCleanupIntervalMs: 120_000,
    });
  });

  it('does not read PORT and HOST (the worker has no HTTP listener)', () => {
    const config = loadConfig({ ...BASE, PORT: 'abc', HOST: '' });

    expect(config).toEqual(loadConfig(BASE));
    expect(Object.keys(config)).not.toContain('port');
    expect(Object.keys(config)).not.toContain('host');
  });
});

describe('SHUTDOWN_TIMEOUT_MS', () => {
  it('defaults to 35 000 ms, longer than the batch transaction timeout', () => {
    const { shutdownTimeoutMs } = loadConfig(BASE);

    expect(shutdownTimeoutMs).toBe(35_000);
    expect(shutdownTimeoutMs).toBeGreaterThan(BATCH_TRANSACTION_TIMEOUT_MS);
  });

  it.each([
    ['1', 1],
    ['10000', 10_000],
    ['600000', 600_000],
  ])('an explicit %s wins over the default', (value, expected) => {
    expect(loadConfig({ ...BASE, SHUTDOWN_TIMEOUT_MS: value }).shutdownTimeoutMs).toBe(expected);
  });

  it.each(['0', '600001'])('rejects %s naming only SHUTDOWN_TIMEOUT_MS', (value) => {
    const lines = configErrorMessage({ ...BASE, SHUTDOWN_TIMEOUT_MS: value }).split('\n');

    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^ {2}SHUTDOWN_TIMEOUT_MS: /);
  });
});

describe('MAX_ATTEMPTS default', () => {
  it('is 10: nine pauses of 2, 4, ... 512 s keep a failing event alive for about 17 minutes', () => {
    const { maxAttempts } = loadConfig(BASE);
    const pausesSeconds = Array.from({ length: maxAttempts - 1 }, (_, index) =>
      Math.min(RETRY_BASE_DELAY_SECONDS * 2 ** index, MAX_RETRY_DELAY_SECONDS),
    );

    expect(maxAttempts).toBe(10);
    expect(pausesSeconds.reduce((sum, pause) => sum + pause, 0)).toBe(1022);
  });
});

describe('BATCH_SIZE upper bound', () => {
  it('is the largest batch whose Redis commands, all timing out, still end inside the batch transaction', () => {
    expect(loadConfig({ ...BASE, BATCH_SIZE: String(MAX_BATCH_SIZE) }).batchSize).toBe(MAX_BATCH_SIZE);
    expect(configErrorMessage({ ...BASE, BATCH_SIZE: String(MAX_BATCH_SIZE + 1) })).toMatch(/^ {2}BATCH_SIZE: /m);
    expect(MAX_BATCH_SIZE * REDIS_COMMAND_TIMEOUT_MS).toBeLessThan(BATCH_TRANSACTION_TIMEOUT_MS);
  });
});

describe('bounded integer variables', () => {
  const BOUNDS = [
    ['POLL_INTERVAL_MS', 10, 60_000],
    ['BATCH_SIZE', 1, 100],
    ['MAX_ATTEMPTS', 1, 100],
    ['OUTBOX_RETENTION_HOURS', 1, 8760],
    ['OUTBOX_CLEANUP_INTERVAL_MS', 60_000, 86_400_000],
  ] as const;
  const ACCEPTED_CASES = BOUNDS.flatMap(
    ([name, min, max]) =>
      [
        [name, String(min), min],
        [name, String(max), max],
      ] as const,
  );
  const REJECTED_CASES = BOUNDS.flatMap(
    ([name, min, max]) =>
      [
        [name, String(min - 1)],
        [name, String(max + 1)],
      ] as const,
  );
  const FIELD = {
    POLL_INTERVAL_MS: 'pollIntervalMs',
    BATCH_SIZE: 'batchSize',
    MAX_ATTEMPTS: 'maxAttempts',
    OUTBOX_RETENTION_HOURS: 'outboxRetentionHours',
    OUTBOX_CLEANUP_INTERVAL_MS: 'outboxCleanupIntervalMs',
  } as const;

  it.each(ACCEPTED_CASES)('%s=%s is accepted as %d', (name, value, numeric) => {
    expect(loadConfig({ ...BASE, [name]: value })[FIELD[name]]).toBe(numeric);
  });

  it.each(REJECTED_CASES)('%s=%s is rejected naming only that variable', (name, value) => {
    const lines = configErrorMessage({ ...BASE, [name]: value }).split('\n');

    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(INVALID_ENV_HEADER);
    expect(lines[1]).toMatch(new RegExp(`^ {2}${name}: `));
  });

  const BAD_FORMATS = ['', ' 5', '1e3', '0x10', '5.0', '-1', '+5', '5 '];
  const FORMAT_CASES = BOUNDS.flatMap(([name]) => BAD_FORMATS.map((value) => [name, value] as const));

  it.each(FORMAT_CASES)('%s rejects non-digit value %j naming only that variable', (name, value) => {
    const message = configErrorMessage({ ...BASE, [name]: value });

    expect(message).toBe([INVALID_ENV_HEADER, `  ${name}: must contain digits only`].join('\n'));
  });

  it('reports each invalid variable on its own line in one error', () => {
    const message = configErrorMessage({ ...BASE, BATCH_SIZE: '0', MAX_ATTEMPTS: '101' });

    const lines = message.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^ {2}BATCH_SIZE: /);
    expect(lines[2]).toMatch(/^ {2}MAX_ATTEMPTS: /);
  });
});

describe('required connection variables', () => {
  it('rejects a missing REDIS_URL naming it only', () => {
    const message = configErrorMessage({ DATABASE_URL: DB_URL });

    expect(message).toContain('REDIS_URL');
    expect(message).not.toContain('DATABASE_URL');
  });

  it('rejects a non-redis REDIS_URL naming it', () => {
    expect(configErrorMessage({ ...BASE, REDIS_URL: 'http://x' })).toContain('REDIS_URL');
  });

  it.each([LOCAL_REDIS_URL, 'rediss://cache.internal:6379/2'])('accepts %s as redisUrl', (value) => {
    expect(loadConfig({ ...BASE, REDIS_URL: value }).redisUrl).toBe(value);
  });

  it('rejects a missing DATABASE_URL naming it only', () => {
    const message = configErrorMessage({ REDIS_URL: FAKE_REDIS_URL });

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('REDIS_URL');
  });

  it('never puts the DATABASE_URL value into the error text', () => {
    const message = configErrorMessage({ ...BASE, DATABASE_URL: '', BATCH_SIZE: 'x' });

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('secret-pass');
  });

  it('never echoes the DATABASE_URL value when another variable is invalid', () => {
    expect(configErrorMessage({ ...BASE, MAX_ATTEMPTS: '0' })).not.toContain('secret-pass');
  });
});

describe('.env.example seam', () => {
  const packageDir = fileURLToPath(new URL('../..', import.meta.url));

  it('has .env.example that loadConfig accepts as a whole, without PORT and HOST, with the worker shutdown timeout', async () => {
    const env = await readEnvExample(packageDir);

    expect(env).toEqual({
      DATABASE_URL: 'postgresql://orders:orders@localhost:5433/orders',
      REDIS_URL: LOCAL_REDIS_URL,
      LOG_LEVEL: 'info',
      POLL_INTERVAL_MS: '1000',
      BATCH_SIZE: '50',
      MAX_ATTEMPTS: '10',
      SHUTDOWN_TIMEOUT_MS: '35000',
      SLOW_QUERY_MS: '200',
      SLOW_REDIS_MS: '50',
      OUTBOX_RETENTION_HOURS: '168',
      OUTBOX_CLEANUP_INTERVAL_MS: '3600000',
    });
    expect(loadConfig(env)).toEqual({
      databaseUrl: 'postgresql://orders:orders@localhost:5433/orders',
      redisUrl: LOCAL_REDIS_URL,
      logLevel: 'info',
      shutdownTimeoutMs: DEFAULT_SHUTDOWN_TIMEOUT_MS,
      slowQueryMs: DEFAULT_SLOW_QUERY_MS,
      slowRedisMs: DEFAULT_SLOW_REDIS_MS,
      pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
      batchSize: DEFAULT_BATCH_SIZE,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      outboxRetentionHours: DEFAULT_OUTBOX_RETENTION_HOURS,
      outboxCleanupIntervalMs: DEFAULT_OUTBOX_CLEANUP_INTERVAL_MS,
    });
  });

  it('loads .env in start and dev scripts that run src/main.ts', async () => {
    const pkg = await readFile(`${packageDir}package.json`, 'utf8');
    const scripts: unknown = JSON.parse(pkg);

    expect(scripts).toMatchObject({
      scripts: {
        start: 'node --env-file-if-exists=.env src/main.ts',
        dev: 'node --env-file-if-exists=.env --watch src/main.ts',
      },
    });
  });
});
