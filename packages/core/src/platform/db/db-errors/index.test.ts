import { Prisma } from '@orders/core';
import { describe, expect, it } from 'vitest';
import { isForeignKeyViolation } from '../../../index.ts';

function prismaError(code: string, message = 'failure'): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test' });
}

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
