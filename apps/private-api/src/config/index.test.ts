import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  FAKE_DATABASE_URL,
  FAKE_REDIS_URL,
  INVALID_ENV_HEADER,
  LOCAL_REDIS_URL,
  configErrorMessage as configErrorMessageOf,
  readEnvExample,
} from '@orders/core/testing';
import type { TestEnv } from '@orders/core/testing';
import {
  DEFAULT_SLOW_QUERY_MS,
  DEFAULT_SLOW_REDIS_MS,
  HTTP_SHUTDOWN_TIMEOUT_MS,
  RATE_LIMIT_WINDOW_MS,
} from '@orders/core/http';
import { DEFAULT_RATE_LIMIT_MAX, loadConfig } from './index.ts';

const KEY = 'k'.repeat(32);
const BASE = { DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, PRIVATE_API_KEY: KEY };

function configErrorMessage(env: TestEnv): string {
  return configErrorMessageOf(() => loadConfig(env));
}

describe('loadConfig defaults', () => {
  it('applies defaults and port 3001 when only the required variables are set', () => {
    expect(loadConfig(BASE)).toEqual({
      port: 3001,
      host: '0.0.0.0',
      databaseUrl: FAKE_DATABASE_URL,
      redisUrl: FAKE_REDIS_URL,
      apiKey: KEY,
      logLevel: undefined,
      shutdownTimeoutMs: HTTP_SHUTDOWN_TIMEOUT_MS,
      trustProxy: [],
      rateLimit: { max: DEFAULT_RATE_LIMIT_MAX, windowMs: RATE_LIMIT_WINDOW_MS },
      slowQueryMs: DEFAULT_SLOW_QUERY_MS,
      slowRedisMs: DEFAULT_SLOW_REDIS_MS,
    });
  });

  it('reads every variable when all are set', () => {
    expect(
      loadConfig({
        ...BASE,
        PORT: '8081',
        HOST: '127.0.0.1',
        LOG_LEVEL: 'debug',
        SHUTDOWN_TIMEOUT_MS: '5000',
        TRUST_PROXY: '192.0.2.0/24',
        RATE_LIMIT_MAX: '40',
        SLOW_QUERY_MS: '500',
        SLOW_REDIS_MS: '0',
      }),
    ).toEqual({
      port: 8081,
      host: '127.0.0.1',
      databaseUrl: FAKE_DATABASE_URL,
      redisUrl: FAKE_REDIS_URL,
      apiKey: KEY,
      logLevel: 'debug',
      shutdownTimeoutMs: 5000,
      trustProxy: ['192.0.2.0/24'],
      rateLimit: { max: 40, windowMs: RATE_LIMIT_WINDOW_MS },
      slowQueryMs: 500,
      slowRedisMs: 0,
    });
  });

  it.each([
    ['PORT', '0'],
    ['SHUTDOWN_TIMEOUT_MS', '0'],
    ['SLOW_QUERY_MS', '-1'],
    ['SLOW_REDIS_MS', '60001'],
    ['LOG_LEVEL', 'loud'],
    ['HOST', ''],
    ['DATABASE_URL', ''],
  ])('rejects an invalid %s naming it (base shape is wired)', (key, value) => {
    expect(configErrorMessage({ ...BASE, [key]: value })).toContain(key);
  });
});

describe('RATE_LIMIT_MAX and TRUST_PROXY', () => {
  it('defaults to 300 requests a minute per client IP (the spec value)', () => {
    expect([DEFAULT_RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS]).toEqual([300, 60_000]);
  });

  it.each([
    ['1', 1],
    ['1000000', 1_000_000],
  ])('reads RATE_LIMIT_MAX %j as %d requests a minute', (value, max) => {
    expect(loadConfig({ ...BASE, RATE_LIMIT_MAX: value }).rateLimit).toEqual({ max, windowMs: RATE_LIMIT_WINDOW_MS });
  });

  it.each(['0', '1000001', '-1', '1.5', '', 'ten'])('rejects RATE_LIMIT_MAX %j naming it only', (value) => {
    const message = configErrorMessage({ ...BASE, RATE_LIMIT_MAX: value });

    expect(message.startsWith(`${INVALID_ENV_HEADER}\n  RATE_LIMIT_MAX: `)).toBe(true);
    expect(message.split('\n')).toHaveLength(2);
  });

  it.each(['true', '1', '10.0.0.0/33'])('rejects TRUST_PROXY %j naming it only', (value) => {
    expect(configErrorMessage({ ...BASE, TRUST_PROXY: value }).split('\n')).toEqual([
      INVALID_ENV_HEADER,
      '  TRUST_PROXY: must list proxy addresses or networks (CIDR), or loopback, linklocal, uniquelocal',
    ]);
  });

  it('reads TRUST_PROXY into the list of trusted proxies, none when empty', () => {
    expect([
      loadConfig({ ...BASE, TRUST_PROXY: 'loopback, 10.0.0.1' }).trustProxy,
      loadConfig({ ...BASE, TRUST_PROXY: '' }).trustProxy,
    ]).toEqual([['loopback', '10.0.0.1'], []]);
  });
});

describe('PRIVATE_API_KEY', () => {
  it('rejects a missing key naming it only', () => {
    const message = configErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL });

    expect(message).toContain('PRIVATE_API_KEY');
    expect(message).not.toContain('DATABASE_URL');
    expect(message).not.toContain('REDIS_URL');
  });

  it('rejects an empty key naming it', () => {
    expect(configErrorMessage({ ...BASE, PRIVATE_API_KEY: '' })).toContain('PRIVATE_API_KEY');
  });

  it('rejects 31 characters with the pinned message and without the value', () => {
    const value = 'k'.repeat(31);

    const message = configErrorMessage({ ...BASE, PRIVATE_API_KEY: value });

    expect(message).toBe([INVALID_ENV_HEADER, '  PRIVATE_API_KEY: must be at least 32 bytes'].join('\n'));
    expect(message).not.toContain(value);
  });

  it('accepts 32 characters and exposes them as apiKey', () => {
    expect(loadConfig({ ...BASE, PRIVATE_API_KEY: 'k'.repeat(32) }).apiKey).toBe('k'.repeat(32));
  });

  it('accepts every printable ASCII symbol from ! to ~', () => {
    const symbols = Array.from({ length: 0x7e - 0x21 + 1 }, (_unused, index) => String.fromCharCode(0x21 + index)).join(
      '',
    );

    expect(loadConfig({ ...BASE, PRIVATE_API_KEY: symbols }).apiKey).toBe(symbols);
  });

  it.each([
    ['a leading space', ` ${'k'.repeat(32)}`],
    ['a trailing space', `${'k'.repeat(32)} `],
    ['an inner space', `${'k'.repeat(16)} ${'k'.repeat(16)}`],
    ['a tab', `${'k'.repeat(16)}\t${'k'.repeat(16)}`],
    ['a trailing newline', `${'k'.repeat(32)}\n`],
    ['32 spaces', ' '.repeat(32)],
  ])('rejects %s with the printable-ASCII message and without the value', (_name, value) => {
    const message = configErrorMessage({ ...BASE, PRIVATE_API_KEY: value });

    expect(message).toBe([INVALID_ENV_HEADER, '  PRIVATE_API_KEY: must contain printable ASCII only'].join('\n'));
  });

  it('rejects 16 Cyrillic characters (32 bytes) because they are not ASCII', () => {
    // Non-ASCII on purpose: Cyrillic letters are two UTF-8 bytes each, so 16 of them reach 32 bytes without being ASCII.
    const value = 'ключ'.repeat(4);

    const message = configErrorMessage({ ...BASE, PRIVATE_API_KEY: value });

    expect(Buffer.byteLength(value, 'utf8')).toBe(32);
    expect(message).toContain('PRIVATE_API_KEY: must contain printable ASCII only');
    expect(message).not.toContain(value);
  });

  it('rejects a 32-byte key made of 31 ASCII characters plus one non-ASCII character', () => {
    const value = `${'k'.repeat(30)}é`;

    expect(configErrorMessage({ ...BASE, PRIVATE_API_KEY: value })).toContain('must contain printable ASCII only');
  });

  it('never puts a rejected key value into the error text', () => {
    const value = 'secret value with spaces inside it, not a valid key';

    expect(configErrorMessage({ ...BASE, PRIVATE_API_KEY: value })).not.toContain('secret value');
  });
});

describe('REDIS_URL', () => {
  const withoutRedis = { DATABASE_URL: FAKE_DATABASE_URL, PRIVATE_API_KEY: KEY };

  it('rejects a missing REDIS_URL naming it only', () => {
    const message = configErrorMessage(withoutRedis);

    expect(message).toContain('REDIS_URL');
    expect(message).not.toContain('PRIVATE_API_KEY');
  });

  it.each(['http://x', 'localhost:6380', 'postgresql://u:p@127.0.0.1:5433/orders'])(
    'rejects %j naming REDIS_URL',
    (value) => {
      expect(configErrorMessage({ ...withoutRedis, REDIS_URL: value })).toContain('REDIS_URL');
    },
  );

  it.each([LOCAL_REDIS_URL, 'rediss://cache.internal:6379/2'])('accepts %s as redisUrl', (value) => {
    expect(loadConfig({ ...withoutRedis, REDIS_URL: value }).redisUrl).toBe(value);
  });
});

describe('.env.example and scripts seam', () => {
  const packageDir = fileURLToPath(new URL('../..', import.meta.url));

  it('has .env.example that loadConfig accepts as a whole, with port 3001 and the dev Redis', async () => {
    const env = await readEnvExample(packageDir);

    expect(Object.keys(env).toSorted()).toEqual([
      'DATABASE_URL',
      'HOST',
      'LOG_LEVEL',
      'PORT',
      'PRIVATE_API_KEY',
      'RATE_LIMIT_MAX',
      'REDIS_URL',
      'SHUTDOWN_TIMEOUT_MS',
      'SLOW_QUERY_MS',
      'SLOW_REDIS_MS',
      'TRUST_PROXY',
    ]);
    expect(env['PORT']).toBe('3001');
    expect(env['REDIS_URL']).toBe(LOCAL_REDIS_URL);
    expect(() => loadConfig(env)).not.toThrow();
    expect(loadConfig(env)).toMatchObject({
      trustProxy: [],
      rateLimit: { max: DEFAULT_RATE_LIMIT_MAX, windowMs: RATE_LIMIT_WINDOW_MS },
    });
  });

  it('marks the example key as development-only', async () => {
    const text = await readFile(`${packageDir}.env.example`, 'utf8');

    expect(text).toMatch(/#.*(only for development|dev-only)/i);
  });

  it('loads .env in start and dev scripts', async () => {
    const pkg: unknown = JSON.parse(await readFile(`${packageDir}package.json`, 'utf8'));
    const scripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(pkg).scripts;

    expect(scripts['start']).toContain('--env-file-if-exists=.env');
    expect(scripts['dev']).toContain('--env-file-if-exists=.env');
  });
});
