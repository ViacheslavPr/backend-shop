import { Prisma } from '../../../../generated/prisma/client.ts';

const UNIQUE_VIOLATION_CODE = 'P2002';
const FOREIGN_KEY_VIOLATION_CODE = 'P2003';

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION_CODE;
}

export function isForeignKeyViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === FOREIGN_KEY_VIOLATION_CODE;
}
