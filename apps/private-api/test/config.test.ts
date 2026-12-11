import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError } from '@orders/http-kit';
import { loadConfig } from '../src/config.ts';

const DB_URL = 'postgresql://u:p@127.0.0.1:5433/orders_test';
const REDIS = 'redis://127.0.0.1:6380/0';
const KEY = 'k'.repeat(32);
const BASE = { DATABASE_URL: DB_URL, REDIS_URL: REDIS, PRIVATE_API_KEY: KEY };

function configErrorMessage(env: Readonly<Record<string, string | undefined>>): string {
  try {
    loadConfig(env);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('loadConfig did not throw');
}

async function readEnvExample(packageDir: string): Promise<Record<string, string>> {
  const text = await readFile(`${packageDir}.env.example`, 'utf8');
  const entries = text
    .split('\n')
    .map((line) => /^([A-Z_]+)=(.*)$/.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match): [string, string] => [match[1] ?? '', match[2] ?? '']);
  return Object.fromEntries(entries);
}

describe('loadConfig defaults', () => {
  it('applies defaults and port 3001 when only the required variables are set', () => {
    expect(loadConfig(BASE)).toEqual({
      port: 3001,
      host: '0.0.0.0',
      databaseUrl: DB_URL,
      redisUrl: REDIS,
      apiKey: KEY,
      logLevel: undefined,
      shutdownTimeoutMs: 10_000,
    });
  });

  it('reads every variable when all are set', () => {
    expect(
      loadConfig({ ...BASE, PORT: '8081', HOST: '127.0.0.1', LOG_LEVEL: 'debug', SHUTDOWN_TIMEOUT_MS: '5000' }),
    ).toEqual({
      port: 8081,
      host: '127.0.0.1',
      databaseUrl: DB_URL,
      redisUrl: REDIS,
      apiKey: KEY,
      logLevel: 'debug',
      shutdownTimeoutMs: 5000,
    });
  });

  it.each([['PORT', '0'], ['SHUTDOWN_TIMEOUT_MS', '0'], ['LOG_LEVEL', 'loud'], ['HOST', ''], ['DATABASE_URL', '']])(
    'rejects an invalid %s naming it (base shape is wired)',
    (key, value) => {
      expect(configErrorMessage({ ...BASE, [key]: value })).toContain(key);
    },
  );
});

describe('PRIVATE_API_KEY', () => {
  it('rejects a missing key naming it only', () => {
    const message = configErrorMessage({ DATABASE_URL: DB_URL, REDIS_URL: REDIS });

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

    expect(message).toBe(['Invalid environment variables:', '  PRIVATE_API_KEY: must be at least 32 bytes'].join('\n'));
    expect(message).not.toContain(value);
  });

  it('accepts 32 characters and exposes them as apiKey', () => {
    expect(loadConfig({ ...BASE, PRIVATE_API_KEY: 'k'.repeat(32) }).apiKey).toBe('k'.repeat(32));
  });

  it('accepts every printable ASCII symbol from ! to ~', () => {
    const symbols = Array.from({ length: 0x7e - 0x21 + 1 }, (_unused, index) => String.fromCharCode(0x21 + index)).join('');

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

    expect(message).toBe(['Invalid environment variables:', '  PRIVATE_API_KEY: must contain printable ASCII only'].join('\n'));
  });

  it('rejects 16 Cyrillic characters (32 bytes) because they are not ASCII', () => {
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
  const withoutRedis = { DATABASE_URL: DB_URL, PRIVATE_API_KEY: KEY };

  it('rejects a missing REDIS_URL naming it only', () => {
    const message = configErrorMessage(withoutRedis);

    expect(message).toContain('REDIS_URL');
    expect(message).not.toContain('PRIVATE_API_KEY');
  });

  it.each(['http://x', 'localhost:6380', 'postgresql://u:p@127.0.0.1:5433/orders'])('rejects %j naming REDIS_URL', (value) => {
    expect(configErrorMessage({ ...withoutRedis, REDIS_URL: value })).toContain('REDIS_URL');
  });

  it.each(['redis://localhost:6380/0', 'rediss://cache.internal:6379/2'])('accepts %s as redisUrl', (value) => {
    expect(loadConfig({ ...withoutRedis, REDIS_URL: value }).redisUrl).toBe(value);
  });
});

describe('.env.example and scripts seam', () => {
  const packageDir = fileURLToPath(new URL('..', import.meta.url));

  it('has .env.example that loadConfig accepts as a whole, with port 3001 and the dev Redis', async () => {
    const env = await readEnvExample(packageDir);

    expect(Object.keys(env).sort()).toEqual(
      ['DATABASE_URL', 'HOST', 'LOG_LEVEL', 'PORT', 'PRIVATE_API_KEY', 'REDIS_URL', 'SHUTDOWN_TIMEOUT_MS'],
    );
    expect(env['PORT']).toBe('3001');
    expect(env['REDIS_URL']).toBe('redis://localhost:6380/0');
    expect(() => loadConfig(env)).not.toThrow();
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
