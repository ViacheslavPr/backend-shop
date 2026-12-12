import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, baseEnvShape, boundedIntegerSchema, minBytesSecretSchema, parseEnv, processEnvShape } from '../../../http.ts';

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

describe('baseEnvShape defaults', () => {
  it('applies defaults when only DATABASE_URL is set', () => {
    const env = parseBase({ DATABASE_URL: DB_URL });

    expect(env).toEqual({
      PORT: 3000,
      HOST: '0.0.0.0',
      DATABASE_URL: DB_URL,
      LOG_LEVEL: undefined,
      SHUTDOWN_TIMEOUT_MS: 10_000,
    });
  });

  it('uses the default port given by the service', () => {
    const schema = z.object(baseEnvShape(4010));

    expect(parseEnv(schema, { DATABASE_URL: DB_URL }).PORT).toBe(4010);
  });

  it('reads every variable when all are set', () => {
    const env = parseBase({
      PORT: '8080',
      HOST: '127.0.0.1',
      DATABASE_URL: DB_URL,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: '5000',
    });

    expect(env).toEqual({
      PORT: 8080,
      HOST: '127.0.0.1',
      DATABASE_URL: DB_URL,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: 5000,
    });
  });

  it('treats an empty LOG_LEVEL as unset', () => {
    expect(parseBase({ DATABASE_URL: DB_URL, LOG_LEVEL: '' }).LOG_LEVEL).toBeUndefined();
  });

  it('ignores variables outside the shape', () => {
    expect(parseBase({ DATABASE_URL: DB_URL, UNRELATED: 'x' })).not.toHaveProperty('UNRELATED');
  });
});

describe('PORT boundaries', () => {
  it.each(['1', '65535', '3000'])('accepts %j', (port) => {
    expect(parseBase({ DATABASE_URL: DB_URL, PORT: port }).PORT).toBe(Number(port));
  });

  it.each(['0', '65536', '-1', 'abc', '3000.5', '', ' 3000', '3000 ', '0x10', '1e3', '+80'])(
    'rejects %j naming PORT only',
    (port) => {
      const message = baseErrorMessage({ DATABASE_URL: DB_URL, PORT: port });

      expect(message).toContain('PORT');
      expect(message).not.toContain('DATABASE_URL');
    },
  );
});

describe('HOST', () => {
  it('rejects an empty HOST naming HOST only', () => {
    const message = baseErrorMessage({ DATABASE_URL: DB_URL, HOST: '' });

    expect(message).toContain('HOST');
    expect(message).not.toContain('PORT');
  });
});

describe('SHUTDOWN_TIMEOUT_MS', () => {
  it.each(['1', '600000', '10000'])('accepts %j', (value) => {
    expect(parseBase({ DATABASE_URL: DB_URL, SHUTDOWN_TIMEOUT_MS: value }).SHUTDOWN_TIMEOUT_MS).toBe(Number(value));
  });

  it.each(['0', '600001', '-1', 'abc', '1.5', '', ' 100', '0x10', '1e3'])(
    'rejects %j naming SHUTDOWN_TIMEOUT_MS only',
    (value) => {
      const message = baseErrorMessage({ DATABASE_URL: DB_URL, SHUTDOWN_TIMEOUT_MS: value });

      expect(message).toContain('SHUTDOWN_TIMEOUT_MS');
      expect(message).not.toContain('PORT');
    },
  );
});

describe('DATABASE_URL', () => {
  it.each([undefined, ''])('rejects %j naming DATABASE_URL only', (value) => {
    const message = baseErrorMessage({ DATABASE_URL: value });

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('PORT');
  });
});

describe('LOG_LEVEL', () => {
  it.each(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])('accepts %s', (level) => {
    expect(parseBase({ DATABASE_URL: DB_URL, LOG_LEVEL: level }).LOG_LEVEL).toBe(level);
  });

  it.each(['verbose', 'INFO', ' info'])('rejects %j naming LOG_LEVEL', (level) => {
    expect(baseErrorMessage({ DATABASE_URL: DB_URL, LOG_LEVEL: level })).toContain('LOG_LEVEL');
  });
});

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

  it('is an Error carrying the given message', () => {
    const error = new ConfigError('boom');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ConfigError');
    expect(error.message).toBe('boom');
  });

  it('works for any schema: extra keys are reported with their own names', () => {
    const schema = z.object({ ...baseEnvShape(DEFAULT_PORT), CACHE_URL: z.string().min(1) });

    const message = configErrorMessage(() => parseEnv(schema, { DATABASE_URL: DB_URL }));

    expect(message).toEqual(
      ['Invalid environment variables:', '  CACHE_URL: Invalid input: expected string, received undefined'].join('\n'),
    );
  });
});

describe('boundedIntegerSchema', () => {
  const schema = boundedIntegerSchema(5, 10);

  it.each([
    ['5', 5],
    ['7', 7],
    ['10', 10],
  ])('accepts %s (min, middle, max) as the number %d', (raw, expected) => {
    expect(schema.parse(raw)).toBe(expected);
  });

  it.each([['4'], ['11'], ['-5'], ['5.5'], [' 5'], ['5 '], ['+5'], ['0x7'], ['1e1'], [''], ['abc'], ['٧']])(
    'rejects %j',
    (raw) => {
      expect(schema.safeParse(raw).success).toBe(false);
    },
  );

  it('rejects a non-string input', () => {
    expect(schema.safeParse(7).success).toBe(false);
  });
});

describe('minBytesSecretSchema', () => {
  const MIN_BYTES = 8;
  const Schema = z.object({ SESSION_KEY: minBytesSecretSchema(MIN_BYTES) });

  function secretMessage(value: string | undefined): string {
    return configErrorMessage(() => parseEnv(Schema, { SESSION_KEY: value }));
  }

  it('accepts exactly the minimum bytes and returns the value as provided', () => {
    const value = 'k'.repeat(MIN_BYTES);

    expect(parseEnv(Schema, { SESSION_KEY: value })).toEqual({ SESSION_KEY: value });
  });

  it('rejects one byte below the minimum, naming the variable with the pinned message', () => {
    const message = secretMessage('k'.repeat(MIN_BYTES - 1));

    expect(message).toEqual(['Invalid environment variables:', '  SESSION_KEY: must be at least 8 bytes'].join('\n'));
  });

  it('never puts the rejected value into the message', () => {
    const value = 'shortVl';

    expect(secretMessage(value)).not.toContain(value);
  });

  it.each([undefined, ''])('rejects %j naming the variable', (value) => {
    expect(secretMessage(value)).toContain('SESSION_KEY');
  });

  it('counts the trimmed value: padding whitespace is not entropy', () => {
    expect(secretMessage(`${'k'.repeat(MIN_BYTES - 1)} `)).toContain('SESSION_KEY');
    expect(secretMessage(' '.repeat(MIN_BYTES))).toContain('SESSION_KEY');
  });

  it('keeps the padding of an accepted value (only the check trims)', () => {
    const value = ` ${'k'.repeat(MIN_BYTES)} `;

    expect(parseEnv(Schema, { SESSION_KEY: value }).SESSION_KEY).toBe(value);
  });

  it('counts bytes, not characters: 3 Cyrillic characters (6 bytes) fail, 4 (8 bytes) pass', () => {
    const six = 'ж'.repeat(3);
    const eight = 'ж'.repeat(4);

    expect(Buffer.byteLength(six, 'utf8')).toBe(6);
    expect(secretMessage(six)).toContain('SESSION_KEY');
    expect(secretMessage(six)).not.toContain(six);
    expect(Buffer.byteLength(eight, 'utf8')).toBe(8);
    expect(parseEnv(Schema, { SESSION_KEY: eight }).SESSION_KEY).toBe(eight);
  });

  it('uses the given minimum in the message for any threshold', () => {
    const schema = z.object({ OTHER_NAME: minBytesSecretSchema(32) });

    const message = configErrorMessage(() => parseEnv(schema, { OTHER_NAME: 'x' }));

    expect(message).toEqual(['Invalid environment variables:', '  OTHER_NAME: must be at least 32 bytes'].join('\n'));
  });
});

describe('processEnvShape', () => {
  const ProcessSchema = z.object(processEnvShape());

  function parseProcess(env: Readonly<Record<string, string | undefined>>): z.output<typeof ProcessSchema> {
    return parseEnv(ProcessSchema, env);
  }

  it('applies defaults when only DATABASE_URL is set, without PORT and HOST', () => {
    const env = parseProcess({ DATABASE_URL: DB_URL });

    expect(env).toEqual({ DATABASE_URL: DB_URL, LOG_LEVEL: undefined, SHUTDOWN_TIMEOUT_MS: 10_000 });
    expect(Object.keys(env)).not.toContain('PORT');
    expect(Object.keys(env)).not.toContain('HOST');
  });

  it('declares exactly the three process variables', () => {
    expect(Object.keys(processEnvShape()).sort()).toEqual(['DATABASE_URL', 'LOG_LEVEL', 'SHUTDOWN_TIMEOUT_MS']);
  });

  it('does not validate variables it does not declare (PORT: abc is ignored)', () => {
    const env = parseProcess({ DATABASE_URL: DB_URL, PORT: 'abc', HOST: '' });

    expect(env).toEqual({ DATABASE_URL: DB_URL, LOG_LEVEL: undefined, SHUTDOWN_TIMEOUT_MS: 10_000 });
  });

  it('reads every declared variable when all are set', () => {
    const env = parseProcess({ DATABASE_URL: DB_URL, LOG_LEVEL: 'debug', SHUTDOWN_TIMEOUT_MS: '5000' });

    expect(env).toEqual({ DATABASE_URL: DB_URL, LOG_LEVEL: 'debug', SHUTDOWN_TIMEOUT_MS: 5000 });
  });

  it.each([['1'], ['600000']])('accepts SHUTDOWN_TIMEOUT_MS %j', (value) => {
    expect(parseProcess({ DATABASE_URL: DB_URL, SHUTDOWN_TIMEOUT_MS: value }).SHUTDOWN_TIMEOUT_MS).toBe(Number(value));
  });

  it.each([['0'], ['600001'], [''], ['1e3'], [' 5']])('rejects SHUTDOWN_TIMEOUT_MS %j naming it only', (value) => {
    const message = configErrorMessage(() => parseProcess({ DATABASE_URL: DB_URL, SHUTDOWN_TIMEOUT_MS: value }));

    expect(message).toContain('Invalid environment variables:\n  SHUTDOWN_TIMEOUT_MS: ');
    expect(message.split('\n')).toHaveLength(2);
  });

  it('rejects a missing DATABASE_URL and an empty one', () => {
    expect(configErrorMessage(() => parseProcess({}))).toContain('DATABASE_URL: Invalid input: expected string, received undefined');
    expect(configErrorMessage(() => parseProcess({ DATABASE_URL: '' }))).toContain('DATABASE_URL');
  });

  it('rejects an unknown LOG_LEVEL and treats empty as unset', () => {
    expect(configErrorMessage(() => parseProcess({ DATABASE_URL: DB_URL, LOG_LEVEL: 'loud' }))).toContain('LOG_LEVEL');
    expect(parseProcess({ DATABASE_URL: DB_URL, LOG_LEVEL: '' }).LOG_LEVEL).toBeUndefined();
  });

  it('baseEnvShape is processEnvShape plus PORT and HOST with the same schemas', () => {
    const base = baseEnvShape(3000);
    const process = processEnvShape();

    expect(Object.keys(base).sort()).toEqual(['DATABASE_URL', 'HOST', 'LOG_LEVEL', 'PORT', 'SHUTDOWN_TIMEOUT_MS']);
    expect(base.DATABASE_URL).toBeDefined();
    expect(process).not.toHaveProperty('PORT');
    expect(process).not.toHaveProperty('HOST');
  });
});
