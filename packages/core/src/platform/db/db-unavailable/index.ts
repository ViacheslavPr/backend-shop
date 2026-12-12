import { readField } from '../../../shared/read-field/index.ts';
import type { PrismaKnownErrorLike } from '../types.ts';

// Duck typing instead of `instanceof Prisma.PrismaClientKnownRequestError`: this predicate is reached from
// @orders/core/http, which must not load the Prisma runtime. Prisma sets `name` on its error classes.
const PRISMA_KNOWN_ERROR_NAME = 'PrismaClientKnownRequestError';

/** SQLSTATEs Postgres sends when it ends or refuses a session (class 57, operator intervention). */
export const ADMIN_SHUTDOWN = '57P01';
export const CRASH_SHUTDOWN = '57P02';
export const CANNOT_CONNECT_NOW = '57P03';
/** The adapter keeps them in a driver error of kind `postgres` (P2039, or P2010 for a raw query). */
const POSTGRES_DRIVER_KIND = 'postgres';
const UNAVAILABLE_SQLSTATES: ReadonlySet<string> = new Set([ADMIN_SHUTDOWN, CRASH_SHUTDOWN, CANNOT_CONNECT_NOW]);

/** P1001 can't reach the server, P1008 socket timeout, P1017 server closed the connection, P2037 too many clients. */
const UNAVAILABLE_PRISMA_CODES: ReadonlySet<string> = new Set(['P1001', 'P1008', 'P1017', 'P2037']);
/** The same four as @prisma/adapter-pg names them; a raw query carries them inside P2010 instead of their own code. */
const UNAVAILABLE_DRIVER_KINDS: ReadonlySet<string> = new Set([
  'DatabaseNotReachable',
  'SocketTimeout',
  'ConnectionClosed',
  'TooManyConnections',
]);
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

function isPrismaKnownError(error: unknown): error is PrismaKnownErrorLike {
  return error instanceof Error && error.name === PRISMA_KNOWN_ERROR_NAME && 'code' in error && typeof error.code === 'string';
}

function isUnavailableDriverCause(cause: unknown): boolean {
  const kind = readField(cause, 'kind');
  const sqlState = readField(cause, 'originalCode');
  if (kind === POSTGRES_DRIVER_KIND) {
    return typeof sqlState === 'string' && UNAVAILABLE_SQLSTATES.has(sqlState);
  }
  return typeof kind === 'string' && UNAVAILABLE_DRIVER_KINDS.has(kind);
}

function isUnavailablePrismaError(error: PrismaKnownErrorLike): boolean {
  return (
    UNAVAILABLE_PRISMA_CODES.has(error.code) ||
    isUnavailableDriverCause(readField(error, 'meta', 'driverAdapterError', 'cause')) ||
    (error.code === TRANSACTION_START_TIMEOUT_CODE && error.message.endsWith(TRANSACTION_START_TIMEOUT_MESSAGE))
  );
}

// Only a plain Error: a subclass (a domain error, say) that happens to carry the same text is not a pg failure.
function isUnavailableDriverMessage(error: unknown): boolean {
  return error instanceof Error && error.constructor === Error && UNAVAILABLE_DRIVER_MESSAGES.has(error.message);
}

/**
 * True when the database could not be reached, refused or ended the session, or had no free connection in time: the
 * request may succeed if retried, so it is not a bug. Constraint violations, missing rows, expired transactions and
 * validation errors are false.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  return isPrismaKnownError(error) ? isUnavailablePrismaError(error) : isUnavailableDriverMessage(error);
}
