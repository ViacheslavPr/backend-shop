import { Prisma } from '@orders/core';
import { describe, expect, it } from 'vitest';
import { isForeignKeyViolation } from '../../../index.ts';
import { captureOtherDatabaseFailures, captureUnavailableDatabaseFailures } from '../../../testing/db/db-failures/index.ts';
import { isDatabaseUnavailable } from './index.ts';

function prismaError(code: string, message = 'failure'): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test' });
}

const UNAVAILABLE = await captureUnavailableDatabaseFailures();
const OTHER = await captureOtherDatabaseFailures();

describe('isForeignKeyViolation', () => {
  it('is true for a Prisma P2003 error', () => {
    expect(isForeignKeyViolation(prismaError('P2003'))).toBe(true);
  });

  it.each(['P2002', 'P2025'])('is false for a Prisma %s error', (code) => {
    expect(isForeignKeyViolation(prismaError(code))).toBe(false);
  });

  it('is false for a plain Error and for non-errors', () => {
    expect(isForeignKeyViolation(new Error('P2003'))).toBe(false);
    expect(isForeignKeyViolation({ code: 'P2003' })).toBe(false);
    expect(isForeignKeyViolation(undefined)).toBe(false);
  });
});

describe('isDatabaseUnavailable', () => {
  it.each(UNAVAILABLE)('is true for a real failure: $name', ({ error }) => {
    expect(isDatabaseUnavailable(error)).toBe(true);
  });

  it.each(OTHER)('is false for a real failure of a healthy database: $name', ({ error }) => {
    expect(isDatabaseUnavailable(error)).toBe(false);
  });

  // A socket timeout (ETIMEDOUT -> SocketTimeout -> P1008) needs a host that drops packets for the OS's whole TCP
  // timeout, which no test can afford: this one shape is built by hand, with Prisma's own class and code.
  it('is true for a Prisma P1008 socket timeout', () => {
    expect(isDatabaseUnavailable(prismaError('P1008', 'Operation has timed out'))).toBe(true);
  });

  it.each([
    ['a P2028 that is not about starting a transaction', prismaError('P2028', 'Transaction API error: Transaction not found.')],
    ['a P2010 with no driver error, whatever its message says', prismaError('P2010', "Raw query failed. Code: `N/A`. Message: `Can't reach database server`")],
    ['a plain Error with another message', new Error('secret db detail')],
    ['a plain Error that only contains a pool message', new Error('Error: timeout exceeded when trying to connect!')],
    ['a raw socket error that never went through Prisma (Redis, for one)', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6380'), { code: 'ECONNREFUSED', syscall: 'connect', errno: -61 })],
    ['a plain object with a Prisma code', { code: 'P1001', message: "Can't reach database server" }],
    ['a string with a pool message', 'timeout exceeded when trying to connect'],
    ['undefined', undefined],
  ])('is false for %s', (_name, error) => {
    expect(isDatabaseUnavailable(error)).toBe(false);
  });
});
