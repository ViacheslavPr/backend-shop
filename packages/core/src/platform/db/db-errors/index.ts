import { Prisma } from '../../../../generated/prisma/client.ts';

const UNIQUE_VIOLATION_CODE = 'P2002';
const FOREIGN_KEY_VIOLATION_CODE = 'P2003';

/** P1001 can't reach the server, P1008 socket timeout, P1017 server closed the connection. */
const UNAVAILABLE_PRISMA_CODES: ReadonlySet<string> = new Set(['P1001', 'P1008', 'P1017']);
/** The same three as @prisma/adapter-pg names them; a raw query carries them inside P2010 instead of the P1 code. */
const UNAVAILABLE_DRIVER_KINDS: ReadonlySet<string> = new Set(['DatabaseNotReachable', 'SocketTimeout', 'ConnectionClosed']);
/** P2028 covers every interactive-transaction failure; only this one means no connection was free in time. */
const TRANSACTION_START_TIMEOUT_CODE = 'P2028';
const TRANSACTION_START_TIMEOUT_MESSAGE = 'Unable to start a transaction in the given time.';
/**
 * node-postgres errors the adapter does not convert, so Prisma rethrows them as plain Errors: the pool-slot wait
 * timed out (pg-pool), a new connection timed out, the server closed the socket (pg Client).
 */
const UNAVAILABLE_DRIVER_MESSAGES: ReadonlySet<string> = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
]);

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION_CODE;
}

export function isForeignKeyViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === FOREIGN_KEY_VIOLATION_CODE;
}

function field(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null ? Reflect.get(source, key) : undefined;
}

function driverErrorKind(error: Prisma.PrismaClientKnownRequestError): unknown {
  return field(field(field(error.meta, 'driverAdapterError'), 'cause'), 'kind');
}

function isUnavailablePrismaError(error: Prisma.PrismaClientKnownRequestError): boolean {
  const kind = driverErrorKind(error);
  return (
    UNAVAILABLE_PRISMA_CODES.has(error.code) ||
    (typeof kind === 'string' && UNAVAILABLE_DRIVER_KINDS.has(kind)) ||
    (error.code === TRANSACTION_START_TIMEOUT_CODE && error.message.endsWith(TRANSACTION_START_TIMEOUT_MESSAGE))
  );
}

/**
 * True when the database could not be reached or had no free connection in time: the request may succeed if retried,
 * so it is not a bug. Constraint violations, missing rows, expired transactions and validation errors are false.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return isUnavailablePrismaError(error);
  }
  return error instanceof Error && UNAVAILABLE_DRIVER_MESSAGES.has(error.message);
}
