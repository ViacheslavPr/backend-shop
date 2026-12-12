import { Prisma } from '../../../../generated/prisma/client.ts';
import { readField } from '../../../shared/read-field/index.ts';
import type { DbErrorInfo } from '../../types.ts';

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Maps a thrown value to DbErrorInfo; anything but a PrismaClientKnownRequestError is a test failure. */
export function toDbErrorInfo(error: unknown): DbErrorInfo {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    throw new Error('Expected a PrismaClientKnownRequestError', { cause: error });
  }
  const cause = readField(error.meta, 'driverAdapterError', 'cause');
  return {
    prismaCode: error.code,
    kind: optionalString(readField(cause, 'kind')),
    pgCode: optionalString(readField(cause, 'originalCode')),
    constraint: optionalString(readField(cause, 'constraint', 'index')),
    pgMessage: optionalString(readField(cause, 'originalMessage')),
  };
}
