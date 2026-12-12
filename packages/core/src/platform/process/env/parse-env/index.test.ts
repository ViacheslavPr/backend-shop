import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, baseEnvShape, parseEnv } from '../../../../http.ts';

const DB_URL = 'postgresql://u:p@127.0.0.1:5433/orders_test';
const DEFAULT_PORT = 3000;
const BaseSchema = z.object(baseEnvShape(DEFAULT_PORT));

function parseBase(env: Readonly<Record<string, string | undefined>>): z.output<typeof BaseSchema> {
  return parseEnv(BaseSchema, env);
}

function configErrorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('parseEnv did not throw');
}

function baseErrorMessage(env: Readonly<Record<string, string | undefined>>): string {
  return configErrorMessage(() => parseBase(env));
}

describe('parseEnv error format', () => {
  it('reports every invalid variable in one pinned message', () => {
    const message = baseErrorMessage({ PORT: '0', LOG_LEVEL: 'loud' });

    expect(message).toEqual(
      [
        'Invalid environment variables:',
        '  PORT: Too small: expected number to be >=1',
        '  DATABASE_URL: Invalid input: expected string, received undefined',
        '  LOG_LEVEL: Invalid input',
      ].join('\n'),
    );
  });

  it('never leaks the DATABASE_URL value into the message', () => {
    const message = baseErrorMessage({ DATABASE_URL: 'postgresql://u:SECRETPW@h/db', PORT: '0' });

    expect(message).toContain('PORT');
    expect(message).not.toContain('SECRETPW');
  });

  it('throws an error named ConfigError', () => {
    let name = '';
    try {
      parseBase({});
    } catch (error: unknown) {
      name = error instanceof Error ? error.name : '';
    }

    expect(name).toBe('ConfigError');
  });

  it('works for any schema: extra keys are reported with their own names', () => {
    const schema = z.object({ ...baseEnvShape(DEFAULT_PORT), CACHE_URL: z.string().min(1) });

    const message = configErrorMessage(() => parseEnv(schema, { DATABASE_URL: DB_URL }));

    expect(message).toEqual(
      ['Invalid environment variables:', '  CACHE_URL: Invalid input: expected string, received undefined'].join('\n'),
    );
  });
});
