import { Prisma } from '@orders/core';
import { describe, expect, it } from 'vitest';
import { isForeignKeyViolation } from '../../../index.ts';
import { isForeignKeyViolationOf } from './index.ts';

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

// Generic names: the helper is about matching any constraint. platform/ may not import modules/ (lint:deps), so the
// orders constraint is exercised where it lives, in the orders service's deleted-meanwhile race test.
const CHECKED_FK = 'parent_child_fkey';
const OTHER_FK = 'other_child_fkey';

/** A P2003 whose meta has the shape @prisma/adapter-pg gives a 23503 with a constraint name (the race tests see it live). */
function foreignKeyError(constraint: string, code = 'P2003'): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('failure', {
    code,
    clientVersion: 'test',
    meta: {
      driverAdapterError: { cause: { kind: 'ForeignKeyConstraintViolation', constraint: { index: constraint } } },
    },
  });
}

describe('isForeignKeyViolationOf', () => {
  it('is true for a P2003 on the named foreign key', () => {
    expect(isForeignKeyViolationOf(foreignKeyError(CHECKED_FK), CHECKED_FK)).toBe(true);
  });

  it.each([
    ['a P2003 on another foreign key', foreignKeyError(OTHER_FK)],
    ['a P2002 naming the same constraint', foreignKeyError(CHECKED_FK, 'P2002')],
    ['a P2003 without meta', prismaError('P2003')],
    ['a plain Error', new Error('P2003')],
  ])('is false for %s', (_case, error) => {
    expect(isForeignKeyViolationOf(error, CHECKED_FK)).toBe(false);
  });
});
