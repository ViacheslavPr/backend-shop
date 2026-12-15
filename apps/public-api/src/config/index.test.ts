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
import {
  DEFAULT_CREDENTIALS_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_SESSION_RATE_LIMIT_MAX,
  loadConfig,
} from './index.ts';

const SECRET = 'a'.repeat(32);

const DEFAULT_RATE_LIMITS = {
  global: { max: DEFAULT_RATE_LIMIT_MAX, windowMs: RATE_LIMIT_WINDOW_MS },
  credentials: { max: DEFAULT_CREDENTIALS_RATE_LIMIT_MAX, windowMs: RATE_LIMIT_WINDOW_MS },
  session: { max: DEFAULT_SESSION_RATE_LIMIT_MAX, windowMs: RATE_LIMIT_WINDOW_MS },
};

function configErrorMessage(env: TestEnv): string {
  return configErrorMessageOf(() => loadConfig(env));
}

describe('loadConfig defaults', () => {
  it('applies defaults when only DATABASE_URL is set', () => {
    const config = loadConfig({ DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, JWT_SECRET: SECRET });

    expect(config).toEqual({
      port: 3000,
      host: '0.0.0.0',
      databaseUrl: FAKE_DATABASE_URL,
      redisUrl: FAKE_REDIS_URL,
      jwtSecret: SECRET,
      logLevel: undefined,
      shutdownTimeoutMs: HTTP_SHUTDOWN_TIMEOUT_MS,
      trustProxy: [],
      rateLimits: DEFAULT_RATE_LIMITS,
      slowQueryMs: DEFAULT_SLOW_QUERY_MS,
      slowRedisMs: DEFAULT_SLOW_REDIS_MS,
    });
  });

  it('reads every variable when all are set', () => {
    const config = loadConfig({
      PORT: '8080',
      HOST: '127.0.0.1',
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: SECRET,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: '5000',
      TRUST_PROXY: '10.0.0.0/8, 192.0.2.10',
      RATE_LIMIT_MAX: '500',
      RATE_LIMIT_CREDENTIALS_MAX: '5',
      RATE_LIMIT_SESSION_MAX: '50',
      SLOW_QUERY_MS: '500',
      SLOW_REDIS_MS: '0',
    });

    expect(config).toEqual({
      port: 8080,
      host: '127.0.0.1',
      databaseUrl: FAKE_DATABASE_URL,
      redisUrl: FAKE_REDIS_URL,
      jwtSecret: SECRET,
      logLevel: 'debug',
      shutdownTimeoutMs: 5000,
      trustProxy: ['10.0.0.0/8', '192.0.2.10'],
      rateLimits: {
        global: { max: 500, windowMs: RATE_LIMIT_WINDOW_MS },
        credentials: { max: 5, windowMs: RATE_LIMIT_WINDOW_MS },
        session: { max: 50, windowMs: RATE_LIMIT_WINDOW_MS },
      },
      slowQueryMs: 500,
      slowRedisMs: 0,
    });
  });

  it('treats an empty LOG_LEVEL as unset', () => {
    const config = loadConfig({
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: SECRET,
      LOG_LEVEL: '',
    });

    expect(config.logLevel).toBeUndefined();
  });
});

describe('base variables are wired through baseEnvShape(3000)', () => {
  it('defaults PORT to 3000', () => {
    expect(loadConfig({ DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, JWT_SECRET: SECRET }).port).toBe(
      3000,
    );
  });

  it.each([
    ['PORT', '0'],
    ['SHUTDOWN_TIMEOUT_MS', '0'],
    ['LOG_LEVEL', 'loud'],
    ['HOST', ''],
    ['DATABASE_URL', ''],
  ])('rejects an invalid %s naming it', (key, value) => {
    expect(
      configErrorMessage({
        DATABASE_URL: FAKE_DATABASE_URL,
        REDIS_URL: FAKE_REDIS_URL,
        JWT_SECRET: SECRET,
        [key]: value,
      }),
    ).toContain(key);
  });

  it('reports base and JWT_SECRET problems together in the http-kit format', () => {
    const message = configErrorMessage({ PORT: '0', LOG_LEVEL: 'loud', JWT_SECRET: SECRET, REDIS_URL: FAKE_REDIS_URL });

    expect(message).toEqual(
      [
        INVALID_ENV_HEADER,
        '  PORT: Too small: expected number to be >=1',
        '  DATABASE_URL: Invalid input: expected string, received undefined',
        '  LOG_LEVEL: Invalid input',
      ].join('\n'),
    );
  });

  it('reports a short JWT_SECRET with the pinned message and without the value', () => {
    const message = configErrorMessage({
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: 'short-secret-value',
    });

    expect(message).toEqual([INVALID_ENV_HEADER, '  JWT_SECRET: must be at least 32 bytes'].join('\n'));
  });
});

describe('JWT_SECRET', () => {
  // Non-ASCII on purpose: a two-byte UTF-8 letter, so the byte count and the character count differ.
  const cyrillic = 'ж';

  it.each([undefined, ''])('rejects %j naming JWT_SECRET only', (value) => {
    const message = configErrorMessage({
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: value,
    });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('DATABASE_URL');
  });

  it('rejects a missing JWT_SECRET naming JWT_SECRET only', () => {
    const message = configErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('PORT');
  });

  it.each([
    ['32 spaces', ' '.repeat(32)],
    ['a blank string', '   '],
    ['a secret of 31 characters padded with a space', `${'k'.repeat(31)} `],
  ])('rejects %s naming JWT_SECRET (blank or too short after trim)', (_name, value) => {
    const message = configErrorMessage({
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: value,
    });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('DATABASE_URL');
  });

  it('rejects 31 ASCII bytes and does not leak the value', () => {
    const value = 'k'.repeat(31);

    const message = configErrorMessage({
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: value,
    });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain(value);
  });

  it('accepts 32 ASCII bytes and exposes them as jwtSecret', () => {
    const value = 'k'.repeat(32);

    expect(
      loadConfig({ DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, JWT_SECRET: value }).jwtSecret,
    ).toBe(value);
  });

  it('rejects 15 Cyrillic characters (30 bytes) naming JWT_SECRET', () => {
    const value = cyrillic.repeat(15);

    const message = configErrorMessage({
      DATABASE_URL: FAKE_DATABASE_URL,
      REDIS_URL: FAKE_REDIS_URL,
      JWT_SECRET: value,
    });

    expect(Buffer.byteLength(value, 'utf8')).toBe(30);
    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain(value);
  });

  it('accepts 16 Cyrillic characters (32 bytes): bytes count, not characters', () => {
    const value = cyrillic.repeat(16);

    const config = loadConfig({ DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, JWT_SECRET: value });

    expect(Buffer.byteLength(value, 'utf8')).toBe(32);
    expect(value).toHaveLength(16);
    expect(config.jwtSecret).toBe(value);
  });
});

describe('REDIS_URL', () => {
  const base = { DATABASE_URL: FAKE_DATABASE_URL, JWT_SECRET: SECRET };

  it.each([undefined, ''])('rejects %j naming REDIS_URL only', (value) => {
    const message = configErrorMessage({ ...base, REDIS_URL: value });

    expect(message).toContain('REDIS_URL');
    expect(message).not.toContain('DATABASE_URL');
    expect(message).not.toContain('JWT_SECRET');
  });

  it('rejects a missing REDIS_URL naming REDIS_URL only', () => {
    const message = configErrorMessage(base);

    expect(message).toContain('REDIS_URL');
    expect(message).not.toContain('PORT');
  });

  it.each(['http://x', 'localhost:6380', 'not a url', 'postgresql://u:p@127.0.0.1:5433/orders'])(
    'rejects %j (not a redis URL) naming REDIS_URL',
    (value) => {
      expect(configErrorMessage({ ...base, REDIS_URL: value })).toContain('REDIS_URL');
    },
  );

  it.each([LOCAL_REDIS_URL, 'rediss://cache.internal:6379/2'])('accepts %s and exposes it as redisUrl', (value) => {
    expect(loadConfig({ ...base, REDIS_URL: value }).redisUrl).toBe(value);
  });
});

describe('rate limits', () => {
  const base = { DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, JWT_SECRET: SECRET };

  it('defaults to 100 a minute overall, 10 for login and register, 30 for refresh and logout (the spec values)', () => {
    expect([
      DEFAULT_RATE_LIMIT_MAX,
      DEFAULT_CREDENTIALS_RATE_LIMIT_MAX,
      DEFAULT_SESSION_RATE_LIMIT_MAX,
      RATE_LIMIT_WINDOW_MS,
    ]).toEqual([100, 10, 30, 60_000]);
  });

  it.each([
    ['RATE_LIMIT_MAX', 'global'],
    ['RATE_LIMIT_CREDENTIALS_MAX', 'credentials'],
    ['RATE_LIMIT_SESSION_MAX', 'session'],
  ] as const)('reads %s into rateLimits.%s alone, from 1 to 1000000', (variable, bucket) => {
    const lowest = loadConfig({ ...base, [variable]: '1' });
    const highest = loadConfig({ ...base, [variable]: '1000000' });

    expect(lowest.rateLimits).toEqual({ ...DEFAULT_RATE_LIMITS, [bucket]: { max: 1, windowMs: RATE_LIMIT_WINDOW_MS } });
    expect(highest.rateLimits[bucket]).toEqual({ max: 1_000_000, windowMs: RATE_LIMIT_WINDOW_MS });
  });

  it.each(['RATE_LIMIT_MAX', 'RATE_LIMIT_CREDENTIALS_MAX', 'RATE_LIMIT_SESSION_MAX'])(
    'rejects %s of 0, 1000001, -1, 1.5, empty or text, naming it only',
    (variable) => {
      const messages = ['0', '1000001', '-1', '1.5', '', 'ten'].map((value) =>
        configErrorMessage({ ...base, [variable]: value }),
      );

      expect(
        messages.every(
          (message) => message.startsWith(`${INVALID_ENV_HEADER}\n  ${variable}: `) && message.split('\n').length === 2,
        ),
      ).toBe(true);
    },
  );
});

describe('TRUST_PROXY', () => {
  const base = { DATABASE_URL: FAKE_DATABASE_URL, REDIS_URL: FAKE_REDIS_URL, JWT_SECRET: SECRET };

  it.each([
    ['192.0.2.10', ['192.0.2.10']],
    ['10.0.0.0/8,loopback', ['10.0.0.0/8', 'loopback']],
    ['', []],
  ])('reads %j as trustProxy %j', (value, expected) => {
    expect(loadConfig({ ...base, TRUST_PROXY: value }).trustProxy).toEqual(expected);
  });

  it.each(['true', '1', '10.0.0.0/33'])('rejects %j naming TRUST_PROXY only', (value) => {
    expect(configErrorMessage({ ...base, TRUST_PROXY: value }).split('\n')).toEqual([
      INVALID_ENV_HEADER,
      '  TRUST_PROXY: must list proxy addresses or networks (CIDR), or loopback, linklocal, uniquelocal',
    ]);
  });
});

describe('.env.example and scripts seam', () => {
  const packageDir = fileURLToPath(new URL('../..', import.meta.url));

  it('has .env.example with exactly the keys the app reads, which loadConfig accepts', async () => {
    const env = await readEnvExample(packageDir);

    expect(Object.keys(env).toSorted()).toEqual([
      'DATABASE_URL',
      'HOST',
      'JWT_SECRET',
      'LOG_LEVEL',
      'PORT',
      'RATE_LIMIT_CREDENTIALS_MAX',
      'RATE_LIMIT_MAX',
      'RATE_LIMIT_SESSION_MAX',
      'REDIS_URL',
      'SHUTDOWN_TIMEOUT_MS',
      'SLOW_QUERY_MS',
      'SLOW_REDIS_MS',
      'TRUST_PROXY',
    ]);
    expect(env['REDIS_URL']).toBe(LOCAL_REDIS_URL);
    expect(() => loadConfig(env)).not.toThrow();
    expect(loadConfig(env)).toMatchObject({ trustProxy: [], rateLimits: DEFAULT_RATE_LIMITS });
  });

  it('loads .env in start and dev scripts', async () => {
    const pkg: unknown = JSON.parse(await readFile(`${packageDir}package.json`, 'utf8'));
    const scripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(pkg).scripts;

    expect(scripts['start']).toContain('--env-file-if-exists=.env');
    expect(scripts['dev']).toContain('--env-file-if-exists=.env');
  });
});
