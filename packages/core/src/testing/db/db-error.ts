import { Prisma } from '../../../generated/prisma/client.ts';
import type { DbErrorInfo } from '../../../prisma/types.ts';

function field(source: unknown, key: string): unknown {
  if (typeof source !== 'object' || source === null) {
    return undefined;
  }
  const value: unknown = Reflect.get(source, key);
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Maps a thrown value to DbErrorInfo; anything but a PrismaClientKnownRequestError is a test failure. */
export function toDbErrorInfo(error: unknown): DbErrorInfo {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    throw new Error('Expected a PrismaClientKnownRequestError', { cause: error });
  }
  const cause = field(field(error.meta, 'driverAdapterError'), 'cause');
  return {
    prismaCode: error.code,
    kind: optionalString(field(cause, 'kind')),
    pgCode: optionalString(field(cause, 'originalCode')),
    constraint: optionalString(field(field(cause, 'constraint'), 'index')),
    pgMessage: optionalString(field(cause, 'originalMessage')),
  };
}

/** Returns whatever the operation rejected with; fails if it resolved. */
export async function captureRejection(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the operation to be rejected, but it succeeded');
}
