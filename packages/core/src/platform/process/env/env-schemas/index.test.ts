import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DEFAULT_SLOW_QUERY_MS,
  DEFAULT_SLOW_REDIS_MS,
  HTTP_SHUTDOWN_TIMEOUT_MS,
  baseEnvShape,
  boundedIntegerSchema,
  minBytesSecretSchema,
  parseEnv,
  processEnvShape,
  rateLimitMaxSchema,
} from '../../../../http.ts';
import {
  BASE_DEFAULT_PORT,
  FAKE_DATABASE_URL,
  baseErrorMessage,
  configErrorMessage,
  parseBase,
} from '../../../../testing/env/index.ts';
import type { TestEnv } from '../../../../testing/types.ts';
import { INVALID_ENV_HEADER } from '../parse-env/index.ts';
import { MAX_SLOW_THRESHOLD_MS } from './index.ts';

describe('baseEnvShape defaults', () => {
  it('applies defaults when only DATABASE_URL is set', () => {
    const env = parseBase({ DATABASE_URL: FAKE_DATABASE_URL });

    expect(env).toEqual({
      PORT: BASE_DEFAULT_PORT,
      HOST: '0.0.0.0',
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: undefined,
      SHUTDOWN_TIMEOUT_MS: HTTP_SHUTDOWN_TIMEOUT_MS,
      SLOW_QUERY_MS: DEFAULT_SLOW_QUERY_MS,
      SLOW_REDIS_MS: DEFAULT_SLOW_REDIS_MS,
      TRUST_PROXY: [],
    });
  });

  it('uses the default port given by the service', () => {
    const schema = z.object(baseEnvShape(4010));

    expect(parseEnv(schema, { DATABASE_URL: FAKE_DATABASE_URL }).PORT).toBe(4010);
  });

  it('reads every variable when all are set', () => {
    const env = parseBase({
      PORT: '8080',
      HOST: '127.0.0.1',
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: '5000',
      SLOW_QUERY_MS: '500',
      SLOW_REDIS_MS: '0',
      TRUST_PROXY: '10.0.0.0/8',
    });

    expect(env).toEqual({
      PORT: 8080,
      HOST: '127.0.0.1',
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: 5000,
      SLOW_QUERY_MS: 500,
      SLOW_REDIS_MS: 0,
      TRUST_PROXY: ['10.0.0.0/8'],
    });
  });

  it('treats an empty LOG_LEVEL as unset', () => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, LOG_LEVEL: '' }).LOG_LEVEL).toBeUndefined();
  });

  it('ignores variables outside the shape', () => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, UNRELATED: 'x' })).not.toHaveProperty('UNRELATED');
  });
});

describe('PORT boundaries', () => {
  it.each(['1', '65535', '3000'])('accepts %j', (port) => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, PORT: port }).PORT).toBe(Number(port));
  });

  it.each(['0', '65536', '-1', 'abc', '3000.5', '', ' 3000', '3000 ', '0x10', '1e3', '+80'])(
    'rejects %j naming PORT only',
    (port) => {
      const message = baseErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, PORT: port });

      expect(message).toContain('PORT');
      expect(message).not.toContain('DATABASE_URL');
    },
  );
});

describe('HOST', () => {
  it('rejects an empty HOST naming HOST only', () => {
    const message = baseErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, HOST: '' });

    expect(message).toContain('HOST');
    expect(message).not.toContain('PORT');
  });
});

describe('SHUTDOWN_TIMEOUT_MS', () => {
  it.each(['1', '600000', '10000'])('accepts %j', (value) => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, SHUTDOWN_TIMEOUT_MS: value }).SHUTDOWN_TIMEOUT_MS).toBe(
      Number(value),
    );
  });

  it.each(['0', '600001', '-1', 'abc', '1.5', '', ' 100', '0x10', '1e3'])(
    'rejects %j naming SHUTDOWN_TIMEOUT_MS only',
    (value) => {
      const message = baseErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, SHUTDOWN_TIMEOUT_MS: value });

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
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, LOG_LEVEL: level }).LOG_LEVEL).toBe(level);
  });

  it.each(['verbose', 'INFO', ' info'])('rejects %j naming LOG_LEVEL', (level) => {
    expect(baseErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, LOG_LEVEL: level })).toContain('LOG_LEVEL');
  });
});

describe('TRUST_PROXY', () => {
  it.each([
    ['one address', '192.0.2.10', ['192.0.2.10']],
    ['an IPv4 network', '10.0.0.0/8', ['10.0.0.0/8']],
    ['an IPv6 address and network', '2001:db8::1, 2001:db8::/32', ['2001:db8::1', '2001:db8::/32']],
    ['a named range of proxy-addr', 'loopback', ['loopback']],
    [
      'a list with spaces around the commas',
      '10.0.0.0/8 , 192.0.2.10,uniquelocal',
      ['10.0.0.0/8', '192.0.2.10', 'uniquelocal'],
    ],
    ['the widest prefixes', '0.0.0.0/32, ::/128', ['0.0.0.0/32', '::/128']],
  ])('reads %s as the trusted proxies', (_case, value, expected) => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, TRUST_PROXY: value }).TRUST_PROXY).toEqual(expected);
  });

  it.each([undefined, ''])('trusts no proxy for %j: X-Forwarded-For is ignored by default', (value) => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, TRUST_PROXY: value }).TRUST_PROXY).toEqual([]);
  });

  it.each([
    'true',
    '1',
    'yes',
    '300.1.1.1',
    '10.0.0.0/33',
    '2001:db8::/129',
    '10.0.0.0/',
    '10.0.0.1,',
    ',10.0.0.1',
    'internet',
  ])('rejects %j naming TRUST_PROXY only: trusting every hop would let a client pick its own IP', (value) => {
    const message = baseErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, TRUST_PROXY: value });

    expect(message).toEqual(
      [
        INVALID_ENV_HEADER,
        '  TRUST_PROXY: must list proxy addresses or networks (CIDR), or loopback, linklocal, uniquelocal',
      ].join('\n'),
    );
  });
});

describe('rateLimitMaxSchema', () => {
  const DEFAULT_MAX = 42;
  const Schema = z.object({ SOME_LIMIT: rateLimitMaxSchema(DEFAULT_MAX) });

  it('uses the default the service gives when the variable is unset', () => {
    expect(parseEnv(Schema, {})).toEqual({ SOME_LIMIT: DEFAULT_MAX });
  });

  it.each([
    ['1', 1],
    ['100', 100],
    ['1000000', 1_000_000],
  ])('accepts %j (min, a usual value, max) as %d requests', (value, expected) => {
    expect(parseEnv(Schema, { SOME_LIMIT: value })).toEqual({ SOME_LIMIT: expected });
  });

  it.each(['0', '1000001', '-1', '1.5', '', 'abc', ' 10', '1e3'])('rejects %j naming the variable', (value) => {
    expect(configErrorMessage(() => parseEnv(Schema, { SOME_LIMIT: value }))).toContain('  SOME_LIMIT: ');
  });

  it.each([0, 1_000_001])(
    'refuses a default outside 1..1000000 (%i) like an env value, not used silently',
    (badDefault) => {
      const schema = z.object({ SOME_LIMIT: rateLimitMaxSchema(badDefault) });

      expect(configErrorMessage(() => parseEnv(schema, {}))).toContain('  SOME_LIMIT: ');
    },
  );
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

    expect(message).toEqual([INVALID_ENV_HEADER, '  SESSION_KEY: must be at least 8 bytes'].join('\n'));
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
    // Non-ASCII on purpose: two-byte UTF-8 letters, so the byte count is twice the character count.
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

    expect(message).toEqual([INVALID_ENV_HEADER, '  OTHER_NAME: must be at least 32 bytes'].join('\n'));
  });
});

describe('SLOW_QUERY_MS and SLOW_REDIS_MS', () => {
  it('default to 200 ms for a statement and 50 ms for a Redis command', () => {
    expect([DEFAULT_SLOW_QUERY_MS, DEFAULT_SLOW_REDIS_MS, MAX_SLOW_THRESHOLD_MS]).toEqual([200, 50, 60_000]);
  });

  it.each([
    ['SLOW_QUERY_MS', '0'],
    ['SLOW_QUERY_MS', '60000'],
    ['SLOW_REDIS_MS', '0'],
    ['SLOW_REDIS_MS', '60000'],
  ])('accepts %s %j (0 logs every operation that took any time)', (key, value) => {
    expect(parseBase({ DATABASE_URL: FAKE_DATABASE_URL, [key]: value })).toHaveProperty(key, Number(value));
  });

  it.each([
    ['SLOW_QUERY_MS', '-1'],
    ['SLOW_QUERY_MS', '60001'],
    ['SLOW_QUERY_MS', '1.5'],
    ['SLOW_REDIS_MS', ''],
    ['SLOW_REDIS_MS', '60001'],
    ['SLOW_REDIS_MS', 'abc'],
  ])('rejects %s %j naming it only', (key, value) => {
    const message = baseErrorMessage({ DATABASE_URL: FAKE_DATABASE_URL, [key]: value });

    expect(message).toContain(`${INVALID_ENV_HEADER}\n  ${key}: `);
    expect(message.split('\n')).toHaveLength(2);
  });
});

describe('processEnvShape', () => {
  // Deliberately not the HTTP default: proves the parameter, not a constant, sets the default.
  const SERVICE_DEFAULT_MS = 2 * HTTP_SHUTDOWN_TIMEOUT_MS;
  const ProcessSchema = z.object(processEnvShape(SERVICE_DEFAULT_MS));

  function parseProcess(env: TestEnv): z.output<typeof ProcessSchema> {
    return parseEnv(ProcessSchema, env);
  }

  it('applies the given SHUTDOWN_TIMEOUT_MS default when only DATABASE_URL is set, without PORT and HOST', () => {
    const env = parseProcess({ DATABASE_URL: FAKE_DATABASE_URL });

    expect(env).toEqual({
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: undefined,
      SHUTDOWN_TIMEOUT_MS: SERVICE_DEFAULT_MS,
      SLOW_QUERY_MS: DEFAULT_SLOW_QUERY_MS,
      SLOW_REDIS_MS: DEFAULT_SLOW_REDIS_MS,
    });
    expect(Object.keys(env)).not.toContain('PORT');
    expect(Object.keys(env)).not.toContain('HOST');
  });

  it.each([0, 600_001])(
    'a default outside 1..600000 (%i) is refused like an env value, not used silently',
    (badDefault) => {
      const Schema = z.object(processEnvShape(badDefault));

      expect(() => parseEnv(Schema, { DATABASE_URL: FAKE_DATABASE_URL })).toThrow(/SHUTDOWN_TIMEOUT_MS/);
    },
  );

  it.each([1, 10_000, 35_000, 600_000])('uses %d as the default when the service passes it', (defaultMs) => {
    const schema = z.object(processEnvShape(defaultMs));

    expect(parseEnv(schema, { DATABASE_URL: FAKE_DATABASE_URL }).SHUTDOWN_TIMEOUT_MS).toBe(defaultMs);
  });

  it('lets an explicit SHUTDOWN_TIMEOUT_MS win over the given default', () => {
    expect(parseProcess({ DATABASE_URL: FAKE_DATABASE_URL, SHUTDOWN_TIMEOUT_MS: '10000' }).SHUTDOWN_TIMEOUT_MS).toBe(
      10_000,
    );
  });

  it('declares exactly the five process variables', () => {
    expect(Object.keys(processEnvShape(SERVICE_DEFAULT_MS)).toSorted()).toEqual([
      'DATABASE_URL',
      'LOG_LEVEL',
      'SHUTDOWN_TIMEOUT_MS',
      'SLOW_QUERY_MS',
      'SLOW_REDIS_MS',
    ]);
  });

  it('does not validate variables it does not declare (PORT: abc is ignored)', () => {
    const env = parseProcess({ DATABASE_URL: FAKE_DATABASE_URL, PORT: 'abc', HOST: '' });

    expect(env).toEqual({
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: undefined,
      SHUTDOWN_TIMEOUT_MS: SERVICE_DEFAULT_MS,
      SLOW_QUERY_MS: DEFAULT_SLOW_QUERY_MS,
      SLOW_REDIS_MS: DEFAULT_SLOW_REDIS_MS,
    });
  });

  it('reads every declared variable when all are set', () => {
    const env = parseProcess({
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: '5000',
      SLOW_QUERY_MS: '500',
      SLOW_REDIS_MS: '0',
    });

    expect(env).toEqual({
      DATABASE_URL: FAKE_DATABASE_URL,
      LOG_LEVEL: 'debug',
      SHUTDOWN_TIMEOUT_MS: 5000,
      SLOW_QUERY_MS: 500,
      SLOW_REDIS_MS: 0,
    });
  });

  it.each([['1'], ['600000']])('accepts SHUTDOWN_TIMEOUT_MS %j whatever the default', (value) => {
    expect(parseProcess({ DATABASE_URL: FAKE_DATABASE_URL, SHUTDOWN_TIMEOUT_MS: value }).SHUTDOWN_TIMEOUT_MS).toBe(
      Number(value),
    );
  });

  it.each([['0'], ['600001'], [''], ['1e3'], [' 5']])(
    'rejects SHUTDOWN_TIMEOUT_MS %j naming it only, whatever the default',
    (value) => {
      const message = configErrorMessage(() =>
        parseProcess({ DATABASE_URL: FAKE_DATABASE_URL, SHUTDOWN_TIMEOUT_MS: value }),
      );

      expect(message).toContain(`${INVALID_ENV_HEADER}\n  SHUTDOWN_TIMEOUT_MS: `);
      expect(message.split('\n')).toHaveLength(2);
    },
  );

  it('rejects a missing DATABASE_URL and an empty one', () => {
    expect(configErrorMessage(() => parseProcess({}))).toContain(
      'DATABASE_URL: Invalid input: expected string, received undefined',
    );
    expect(configErrorMessage(() => parseProcess({ DATABASE_URL: '' }))).toContain('DATABASE_URL');
  });

  it('rejects an unknown LOG_LEVEL and treats empty as unset', () => {
    expect(configErrorMessage(() => parseProcess({ DATABASE_URL: FAKE_DATABASE_URL, LOG_LEVEL: 'loud' }))).toContain(
      'LOG_LEVEL',
    );
    expect(parseProcess({ DATABASE_URL: FAKE_DATABASE_URL, LOG_LEVEL: '' }).LOG_LEVEL).toBeUndefined();
  });

  it('baseEnvShape is processEnvShape plus PORT, HOST and TRUST_PROXY, keeping the 10 000 ms HTTP default', () => {
    const base = baseEnvShape(BASE_DEFAULT_PORT);
    const process = processEnvShape(SERVICE_DEFAULT_MS);

    expect(Object.keys(base).toSorted()).toEqual([
      'DATABASE_URL',
      'HOST',
      'LOG_LEVEL',
      'PORT',
      'SHUTDOWN_TIMEOUT_MS',
      'SLOW_QUERY_MS',
      'SLOW_REDIS_MS',
      'TRUST_PROXY',
    ]);
    expect(parseEnv(z.object(base), { DATABASE_URL: FAKE_DATABASE_URL }).SHUTDOWN_TIMEOUT_MS).toBe(10_000);
    expect(process).not.toHaveProperty('PORT');
    expect(process).not.toHaveProperty('HOST');
    expect(process).not.toHaveProperty('TRUST_PROXY');
  });
});
