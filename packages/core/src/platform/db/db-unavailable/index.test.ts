import { Prisma } from '@orders/core';
import { describe, expect, it } from 'vitest';
import {
  captureOtherDatabaseFailures,
  captureUnavailableDatabaseFailures,
} from '../../../testing/db/db-failures/index.ts';
import { testPrisma } from '../../../testing/db/index.ts';
import {
  ADMIN_SHUTDOWN,
  CANNOT_CONNECT_NOW,
  CRASH_SHUTDOWN,
  QUERY_CANCELED,
  USER_CANCEL_MESSAGE,
  isDatabaseUnavailable,
  isStatementTimeout,
} from './index.ts';
import { STATEMENT_TIMEOUT_MESSAGE } from '../../../testing/db/statement-timeout/index.ts';

function prismaError(
  code: string,
  message = 'failure',
  meta?: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test', meta });
}

/** A model-query failure carrying the SQLSTATE as @prisma/adapter-pg reports a Postgres error it has no kind for. */
function postgresError(sqlState: string, originalMessage?: string): Prisma.PrismaClientKnownRequestError {
  return prismaError('P2039', `Database error. Code: \`${sqlState}\`.`, {
    driverAdapterError: { cause: { kind: 'postgres', originalCode: sqlState, originalMessage } },
  });
}

/** A 57014 as a server with a non-English lc_messages words it: any text but the English user-cancel one. */
const LOCALIZED_TIMEOUT_TEXT = 'statement text in another lc_messages locale';

/** lc_messages under which PostgreSQL words its errors in English. */
const ENGLISH_LC_MESSAGES = /^(C|POSIX|en_[A-Z]{2})(\.|$)/;

/** A subclass of Error whose own class is not Error, as a domain error would be. */
class OtherError extends Error {}

const UNAVAILABLE = await captureUnavailableDatabaseFailures();
const OTHER = await captureOtherDatabaseFailures();

describe('isDatabaseUnavailable', () => {
  it('names the SQLSTATEs of class 57 it treats as unavailable', () => {
    // Assert
    expect([ADMIN_SHUTDOWN, CRASH_SHUTDOWN, CANNOT_CONNECT_NOW, QUERY_CANCELED]).toEqual([
      '57P01',
      '57P02',
      '57P03',
      '57014',
    ]);
  });

  it.each(UNAVAILABLE)('is true for a real failure: $name', ({ error }) => {
    // Act + Assert
    expect(isDatabaseUnavailable(error)).toBe(true);
  });

  it.each(OTHER)('is false for a real failure of a healthy database: $name', ({ error }) => {
    // Act + Assert
    expect(isDatabaseUnavailable(error)).toBe(false);
  });

  // A socket timeout (ETIMEDOUT -> SocketTimeout -> P1008) needs a host that drops packets for the OS's whole TCP
  // timeout, which no test can afford: this one shape is built by hand, with Prisma's own class and code.
  it('is true for a Prisma P1008 socket timeout', () => {
    // Act + Assert
    expect(isDatabaseUnavailable(prismaError('P1008', 'Operation has timed out'))).toBe(true);
  });

  // 57P02 (another backend crashed, the postmaster resets every session) cannot be provoked on a shared database: the
  // shape is the one the live 57P01 and 57P03 failures pin, with the other SQLSTATE.
  it('is true for a Postgres crash shutdown (57P02)', () => {
    // Act + Assert
    expect(isDatabaseUnavailable(postgresError(CRASH_SHUTDOWN))).toBe(true);
  });

  it.each([
    [
      'a P2028 that is not about starting a transaction',
      prismaError('P2028', 'Transaction API error: Transaction not found.'),
    ],
    [
      'a P2010 with no driver error, whatever its message says',
      prismaError('P2010', "Raw query failed. Code: `N/A`. Message: `Can't reach database server`"),
    ],
    ['a Postgres error of another SQLSTATE (42501 insufficient privilege)', postgresError('42501')],
    [
      'a Postgres error with no SQLSTATE',
      prismaError('P2039', 'Database error.', { driverAdapterError: { cause: { kind: 'postgres' } } }),
    ],
    ['a plain Error with another message', new Error('secret db detail')],
    ['a plain Error that only contains a pool message', new Error('Error: timeout exceeded when trying to connect!')],
    ['an Error subclass with a pool message', new OtherError('timeout exceeded when trying to connect')],
    [
      "an Error named like Prisma's but with no code",
      Object.assign(new Error("Can't reach database server"), { name: 'PrismaClientKnownRequestError' }),
    ],
    [
      'an Error with a Prisma code but another name',
      Object.assign(new Error("Can't reach database server"), { code: 'P1001' }),
    ],
    [
      'a raw socket error that never went through Prisma (Redis, for one)',
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6380'), {
        code: 'ECONNREFUSED',
        syscall: 'connect',
        errno: -61,
      }),
    ],
    [
      'a plain object with a Prisma code',
      { name: 'PrismaClientKnownRequestError', code: 'P1001', message: "Can't reach database server" },
    ],
    ['a string with a pool message', 'timeout exceeded when trying to connect'],
    ['undefined', undefined],
  ])('is false for %s', (_name, error) => {
    // Act + Assert
    expect(isDatabaseUnavailable(error)).toBe(false);
  });
});

/** The captured failures that are statements PostgreSQL cancelled at statement_timeout. */
const STATEMENT_TIMEOUTS = UNAVAILABLE.filter(({ name }) => name.startsWith('statement timeout'));

describe('isStatementTimeout', () => {
  it('pins the message PostgreSQL sends with a statement_timeout cancel', () => {
    // Assert
    expect(STATEMENT_TIMEOUT_MESSAGE).toBe('canceling statement due to statement timeout');
    expect(STATEMENT_TIMEOUTS.map(({ name }) => name)).toEqual([
      'statement timeout, raw query',
      'statement timeout, model query waiting on a lock',
    ]);
  });

  it.each(STATEMENT_TIMEOUTS)('is true for a real failure: $name', ({ error }) => {
    // Act + Assert
    expect(isStatementTimeout(error)).toBe(true);
  });

  it.each([...UNAVAILABLE.filter((failure) => !STATEMENT_TIMEOUTS.includes(failure)), ...OTHER])(
    'is false for a real failure: $name',
    ({ error }) => {
      // Act + Assert
      expect(isStatementTimeout(error)).toBe(false);
    },
  );

  // Only the English user-cancel text is recognised; any other 57014 is a timeout, so an unknown locale fails toward 503.
  it.each([
    ['names no cause', undefined],
    ['is worded in another locale', LOCALIZED_TIMEOUT_TEXT],
  ])('is true for a 57014 that %s', (_case, message) => {
    // Act + Assert
    expect([
      isStatementTimeout(postgresError(QUERY_CANCELED, message)),
      isDatabaseUnavailable(postgresError(QUERY_CANCELED, message)),
    ]).toEqual([true, true]);
  });

  it('is false for a 57014 worded as a cancel request (pg_cancel_backend), which stays a 500', () => {
    // Act + Assert
    expect(USER_CANCEL_MESSAGE).toBe('canceling statement due to user request');
    expect([
      isStatementTimeout(postgresError(QUERY_CANCELED, USER_CANCEL_MESSAGE)),
      isDatabaseUnavailable(postgresError(QUERY_CANCELED, USER_CANCEL_MESSAGE)),
    ]).toEqual([false, false]);
  });
});

describe('the server messages these texts assume (seam)', () => {
  // STATEMENT_TIMEOUT_MESSAGE and USER_CANCEL_MESSAGE are PostgreSQL's English texts. The deploy notes require
  // lc_messages C or en_*; the test database must speak the same, or the live captures above would test another text.
  it('the test database runs with lc_messages C, POSIX or en_*', async () => {
    // Act
    const [row] = await testPrisma.$queryRaw<{ lc_messages: string }[]>`SHOW lc_messages`;

    // Assert
    expect(row?.lc_messages).toMatch(ENGLISH_LC_MESSAGES);
  });
});
