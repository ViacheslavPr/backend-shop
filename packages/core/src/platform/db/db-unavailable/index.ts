import { readField } from '../../../shared/read-field/index.ts';
import type { PrismaKnownErrorLike } from '../types.ts';

// Duck typing instead of `instanceof Prisma.PrismaClientKnownRequestError`: this predicate is reached from
// @orders/core/http, which must not load the Prisma runtime. Prisma sets `name` on its error classes.
const PRISMA_KNOWN_ERROR_NAME = 'PrismaClientKnownRequestError';

/** SQLSTATEs of class 57 (operator intervention): Postgres ended or refused the session, or cancelled the statement. */
export const ADMIN_SHUTDOWN = '57P01';
export const CRASH_SHUTDOWN = '57P02';
export const CANNOT_CONNECT_NOW = '57P03';
/**
 * The statement was cancelled: it ran or waited for a lock past statement_timeout, or someone cancelled it
 * (pg_cancel_backend). Only the first is an unavailable database: nothing it did is kept (the statement, and any
 * transaction around it, is rolled back), and the same request may well pass once the load or the lock is gone, a 503
 * to retry like a full pool. A deliberate cancel is not a load problem and stays a 500.
 * The two share the SQLSTATE and differ only in their text, which follows the server's lc_messages. So every 57014 is
 * taken for a timeout except the English cancel-request text: under another locale a cancel becomes a 503 (a retry
 * that is harmless), never a timeout a 500. The deploy notes require lc_messages C or en_*.
 */
export const QUERY_CANCELED = '57014';
/** What PostgreSQL (lc_messages C or en_*) says with a 57014 it raised because statement_timeout ran out. */
export const STATEMENT_TIMEOUT_MESSAGE = 'canceling statement due to statement timeout';
/** What PostgreSQL (lc_messages C or en_*) says with a 57014 raised by a cancel request (pg_cancel_backend). */
export const USER_CANCEL_MESSAGE = 'canceling statement due to user request';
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

function driverCauseOf(error: PrismaKnownErrorLike): unknown {
  return readField(error, 'meta', 'driverAdapterError', 'cause');
}

/** A Postgres driver error with SQLSTATE 57014 that is not worded as a cancel request: a statement_timeout. */
function isStatementTimeoutCause(cause: unknown): boolean {
  return (
    readField(cause, 'kind') === POSTGRES_DRIVER_KIND &&
    readField(cause, 'originalCode') === QUERY_CANCELED &&
    readField(cause, 'originalMessage') !== USER_CANCEL_MESSAGE
  );
}

function isUnavailableDriverCause(cause: unknown): boolean {
  const kind = readField(cause, 'kind');
  const sqlState = readField(cause, 'originalCode');
  if (kind === POSTGRES_DRIVER_KIND) {
    return (typeof sqlState === 'string' && UNAVAILABLE_SQLSTATES.has(sqlState)) || isStatementTimeoutCause(cause);
  }
  return typeof kind === 'string' && UNAVAILABLE_DRIVER_KINDS.has(kind);
}

function isUnavailablePrismaError(error: PrismaKnownErrorLike): boolean {
  return (
    UNAVAILABLE_PRISMA_CODES.has(error.code) ||
    isUnavailableDriverCause(driverCauseOf(error)) ||
    (error.code === TRANSACTION_START_TIMEOUT_CODE && error.message.endsWith(TRANSACTION_START_TIMEOUT_MESSAGE))
  );
}

// Only a plain Error: a subclass (a domain error, say) that happens to carry the same text is not a pg failure.
function isUnavailableDriverMessage(error: unknown): boolean {
  return error instanceof Error && error.constructor === Error && UNAVAILABLE_DRIVER_MESSAGES.has(error.message);
}

/**
 * True when the database could not be reached, refused or ended the session, cancelled a statement at its timeout, or
 * had no free connection in time: the request may succeed if retried, so it is not a bug. Constraint violations, missing rows, expired transactions and
 * validation errors are false.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  return isPrismaKnownError(error) ? isUnavailablePrismaError(error) : isUnavailableDriverMessage(error);
}

/** True for a statement PostgreSQL cancelled at its statement_timeout (a 503 worth its own log field), else false. */
export function isStatementTimeout(error: unknown): boolean {
  return isPrismaKnownError(error) && isStatementTimeoutCause(driverCauseOf(error));
}
