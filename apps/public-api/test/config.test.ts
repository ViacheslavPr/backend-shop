import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError } from '@orders/http-kit';
import { loadConfig } from '../src/config.ts';

async function readEnvExample(packageDir: string): Promise<Record<string, string>> {
  const text = await readFile(`${packageDir}.env.example`, 'utf8');
  const entries = text
    .split('\n')
    .map((line) => /^([A-Z_]+)=(.*)$/.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match): [string, string] => [match[1] ?? '', match[2] ?? '']);
  return Object.fromEntries(entries);
}

const DB_URL = 'postgresql://u:p@127.0.0.1:5433/orders_test';
const SECRET = 'a'.repeat(32);
const REDIS = 'redis://127.0.0.1:6380/0';

function configErrorMessage(env: Readonly<Record<string, string | undefined>>): string {
  try {
    loadConfig(env);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('loadConfig did not throw');
}

describe('loadConfig defaults', () => {
  it('applies defaults when only DATABASE_URL is set', () => {
    const config = loadConfig({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: SECRET });

    expect(config).toEqual({
      port: 3000,
      host: '0.0.0.0',
      databaseUrl: DB_URL,
      redisUrl: REDIS,
      jwtSecret: SECRET,
      logLevel: undefined,
      shutdownTimeoutMs: 10_000,
    });
  });

  it('reads every variable when all are set', () => {
    const config = loadConfig({
      PORT: '8080',
      HOST: '127.0.0.1',
      DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: SECRET,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: '5000',
    });

    expect(config).toEqual({
      port: 8080,
      host: '127.0.0.1',
      databaseUrl: DB_URL,
      redisUrl: REDIS,
      jwtSecret: SECRET,
      logLevel: 'debug',
      shutdownTimeoutMs: 5000,
    });
  });

  it('treats an empty LOG_LEVEL as unset', () => {
    const config = loadConfig({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: SECRET, LOG_LEVEL: '' });

    expect(config.logLevel).toBeUndefined();
  });
});

describe('base variables are wired through baseEnvShape(3000)', () => {
  it('defaults PORT to 3000', () => {
    expect(loadConfig({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: SECRET }).port).toBe(3000);
  });

  it.each([['PORT', '0'], ['SHUTDOWN_TIMEOUT_MS', '0'], ['LOG_LEVEL', 'loud'], ['HOST', ''], ['DATABASE_URL', '']])(
    'rejects an invalid %s naming it',
    (key, value) => {
      expect(configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: SECRET, [key]: value })).toContain(key);
    },
  );

  it('reports base and JWT_SECRET problems together in the http-kit format', () => {
    const message = configErrorMessage({ PORT: '0', LOG_LEVEL: 'loud', JWT_SECRET: SECRET, REDIS_URL: REDIS });

    expect(message).toEqual(
      [
        'Invalid environment variables:',
        '  PORT: Too small: expected number to be >=1',
        '  DATABASE_URL: Invalid input: expected string, received undefined',
        '  LOG_LEVEL: Invalid input',
      ].join('\n'),
    );
  });

  it('reports a short JWT_SECRET with the pinned message and without the value', () => {
    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: 'short-secret-value' });

    expect(message).toEqual(['Invalid environment variables:', '  JWT_SECRET: must be at least 32 bytes'].join('\n'));
  });
});

describe('JWT_SECRET', () => {
  const cyrillic = 'ж';

  it.each([undefined, ''])('rejects %j naming JWT_SECRET only', (value) => {
    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: value });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('DATABASE_URL');
  });

  it('rejects a missing JWT_SECRET naming JWT_SECRET only', () => {
    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('PORT');
  });

  it.each([
    ['32 spaces', ' '.repeat(32)],
    ['a blank string', '   '],
    ['a secret of 31 characters padded with a space', `${'k'.repeat(31)} `],
  ])('rejects %s naming JWT_SECRET (blank or too short after trim)', (_name, value) => {
    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: value });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('DATABASE_URL');
  });

  it('rejects 31 ASCII bytes and does not leak the value', () => {
    const value = 'k'.repeat(31);

    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: value });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain(value);
  });

  it('accepts 32 ASCII bytes and exposes them as jwtSecret', () => {
    const value = 'k'.repeat(32);

    expect(loadConfig({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: value }).jwtSecret).toBe(value);
  });

  it('rejects 15 Cyrillic characters (30 bytes) naming JWT_SECRET', () => {
    const value = cyrillic.repeat(15);

    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: value });

    expect(Buffer.byteLength(value, 'utf8')).toBe(30);
    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain(value);
  });

  it('accepts 16 Cyrillic characters (32 bytes): bytes count, not characters', () => {
    const value = cyrillic.repeat(16);

    const config = loadConfig({ DATABASE_URL: DB_URL, REDIS_URL: REDIS, JWT_SECRET: value });

    expect(Buffer.byteLength(value, 'utf8')).toBe(32);
    expect(value).toHaveLength(16);
    expect(config.jwtSecret).toBe(value);
  });
});

describe('REDIS_URL', () => {
  const base = { DATABASE_URL: DB_URL, JWT_SECRET: SECRET };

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

  it.each(['redis://localhost:6380/0', 'rediss://cache.internal:6379/2'])('accepts %s and exposes it as redisUrl', (value) => {
    expect(loadConfig({ ...base, REDIS_URL: value }).redisUrl).toBe(value);
  });
});

describe('.env.example and scripts seam', () => {
  const packageDir = fileURLToPath(new URL('..', import.meta.url));

  it('has .env.example whose every key loadConfig accepts', async () => {
    const env = await readEnvExample(packageDir);

    expect(Object.keys(env)).toEqual(expect.arrayContaining(['PORT', 'HOST', 'DATABASE_URL', 'REDIS_URL', 'JWT_SECRET', 'LOG_LEVEL']));
    expect(env['REDIS_URL']).toBe('redis://localhost:6380/0');
    expect(() => loadConfig(env)).not.toThrow();
  });

  it('loads .env in start and dev scripts', async () => {
    const pkg: unknown = JSON.parse(await readFile(`${packageDir}package.json`, 'utf8'));
    const scripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(pkg).scripts;

    expect(scripts['start']).toContain('--env-file-if-exists=.env');
    expect(scripts['dev']).toContain('--env-file-if-exists=.env');
  });
});
