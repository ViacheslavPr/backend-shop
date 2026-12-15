import { Prisma } from '../../../../generated/prisma/client.ts';
import { readField } from '../../../shared/read-field/index.ts';

const UNIQUE_VIOLATION_CODE = 'P2002';
const FOREIGN_KEY_VIOLATION_CODE = 'P2003';

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION_CODE;
}

export function isForeignKeyViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === FOREIGN_KEY_VIOLATION_CODE;
}

/** A P2003 on the foreign key named `constraint`, as the pg adapter reports it (`meta.driverAdapterError.cause`). */
export function isForeignKeyViolationOf(error: unknown, constraint: string): boolean {
  return (
    isForeignKeyViolation(error) &&
    readField(error, 'meta', 'driverAdapterError', 'cause', 'constraint', 'index') === constraint
  );
}
