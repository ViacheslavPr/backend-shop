import { describe, expect, it } from 'vitest';
import { ADMIN_SHUTDOWN, QUERY_CANCELED, USER_CANCEL_MESSAGE } from '../../../platform/db/db-unavailable/index.ts';
import { STATEMENT_TIMEOUT_MESSAGE } from '../statement-timeout/index.ts';
import { readField } from '../../../shared/read-field/index.ts';
import { STARTING_UP, TOO_MANY_CLIENTS } from '../fake-postgres/index.ts';
import { TERMINATED_BY_ADMIN } from '../terminated-backend/index.ts';
import { captureOtherDatabaseFailures, captureUnavailableDatabaseFailures } from './index.ts';
import type { CapturedFailure } from '../../types.ts';

// Pins what Prisma 7.10.1 + @prisma/adapter-pg 7.10.1 + pg 8.23.1 really reject with, so a library upgrade that
// changes a shape fails here first, not silently in the 503 classification built on these shapes.

interface FailureShape {
  readonly name: string;
  readonly errorClass: string;
  readonly prismaCode: unknown;
  readonly driverKind: unknown;
  /** The SQLSTATE Postgres sent, when the adapter kept it. */
  readonly sqlState: unknown;
  /** The last line of the message: Prisma puts the call site above it. */
  readonly reason: unknown;
}

function shapeOf({ name, error }: CapturedFailure): FailureShape {
  const message = readField(error, 'message');
  return {
    name,
    errorClass: error instanceof Error ? error.constructor.name : typeof error,
    prismaCode: readField(error, 'code'),
    driverKind: readField(error, 'meta', 'driverAdapterError', 'cause', 'kind'),
    sqlState: readField(error, 'meta', 'driverAdapterError', 'cause', 'originalCode'),
    reason: typeof message === 'string' ? message.split('\n').at(-1) : undefined,
  };
}

const KNOWN = 'PrismaClientKnownRequestError';
const REFUSED_REASON = expect.stringMatching(/^Can't reach database server at 127\.0\.0\.1:\d+$/);

describe('captureUnavailableDatabaseFailures', () => {
  it('captures the real shape of every way Postgres can be unavailable', async () => {
    // Act
    const failures = await captureUnavailableDatabaseFailures();

    // Assert
    expect(failures.map(shapeOf)).toEqual([
      {
        name: 'connection refused, model query',
        errorClass: KNOWN,
        prismaCode: 'P1001',
        driverKind: 'DatabaseNotReachable',
        reason: REFUSED_REASON,
      },
      {
        name: 'connection refused, raw query',
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'DatabaseNotReachable',
        reason: expect.stringMatching(
          /^Raw query failed\. Code: `N\/A`\. Message: `Can't reach database server at 127\.0\.0\.1:\d+`$/,
        ),
      },
      {
        name: 'connection refused, interactive transaction',
        errorClass: KNOWN,
        prismaCode: 'P1001',
        driverKind: 'DatabaseNotReachable',
        reason: REFUSED_REASON,
      },
      {
        name: 'host not found, model query',
        errorClass: KNOWN,
        prismaCode: 'P1001',
        driverKind: 'DatabaseNotReachable',
        reason: "Can't reach database server at db.invalid",
      },
      {
        name: 'connection reset, model query',
        errorClass: KNOWN,
        prismaCode: 'P1017',
        driverKind: 'ConnectionClosed',
        reason: 'Server has closed the connection.',
      },
      {
        name: 'connection reset, raw query',
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'ConnectionClosed',
        reason: 'Raw query failed. Code: `N/A`. Message: `Server has closed the connection.`',
      },
      {
        name: 'connection closed by the server, model query',
        errorClass: 'Error',
        prismaCode: undefined,
        driverKind: undefined,
        reason: 'Connection terminated unexpectedly',
      },
      {
        name: 'new-connection timeout, model query',
        errorClass: 'Error',
        prismaCode: undefined,
        driverKind: undefined,
        reason: 'Connection terminated due to connection timeout',
      },
      {
        name: `startup rejected with ${TOO_MANY_CLIENTS.sqlState}, model query`,
        errorClass: KNOWN,
        prismaCode: 'P2037',
        driverKind: 'TooManyConnections',
        sqlState: TOO_MANY_CLIENTS.sqlState,
        reason: `Too many database connections opened: ${TOO_MANY_CLIENTS.message}`,
      },
      {
        name: `startup rejected with ${TOO_MANY_CLIENTS.sqlState}, raw query`,
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'TooManyConnections',
        sqlState: TOO_MANY_CLIENTS.sqlState,
        reason: `Raw query failed. Code: \`${TOO_MANY_CLIENTS.sqlState}\`. Message: \`${TOO_MANY_CLIENTS.message}\``,
      },
      {
        name: `startup rejected with ${STARTING_UP.sqlState}, model query`,
        errorClass: KNOWN,
        prismaCode: 'P2039',
        driverKind: 'postgres',
        sqlState: STARTING_UP.sqlState,
        reason: `Database error. Code: \`${STARTING_UP.sqlState}\`. Message: \`${STARTING_UP.message}\``,
      },
      {
        name: `startup rejected with ${STARTING_UP.sqlState}, raw query`,
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'postgres',
        sqlState: STARTING_UP.sqlState,
        reason: `Raw query failed. Code: \`${STARTING_UP.sqlState}\`. Message: \`${STARTING_UP.message}\``,
      },
      {
        name: 'backend terminated, raw query',
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'postgres',
        sqlState: ADMIN_SHUTDOWN,
        reason: `Raw query failed. Code: \`${ADMIN_SHUTDOWN}\`. Message: \`${TERMINATED_BY_ADMIN}\``,
      },
      {
        name: 'backend terminated, model query',
        errorClass: KNOWN,
        prismaCode: 'P2039',
        driverKind: 'postgres',
        sqlState: ADMIN_SHUTDOWN,
        reason: `Database error. Code: \`${ADMIN_SHUTDOWN}\`. Message: \`${TERMINATED_BY_ADMIN}\``,
      },
      {
        name: 'statement timeout, raw query',
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'postgres',
        sqlState: QUERY_CANCELED,
        reason: `Raw query failed. Code: \`${QUERY_CANCELED}\`. Message: \`${STATEMENT_TIMEOUT_MESSAGE}\``,
      },
      {
        name: 'statement timeout, model query waiting on a lock',
        errorClass: KNOWN,
        prismaCode: 'P2039',
        driverKind: 'postgres',
        sqlState: QUERY_CANCELED,
        reason: `Database error. Code: \`${QUERY_CANCELED}\`. Message: \`${STATEMENT_TIMEOUT_MESSAGE}\``,
      },
      {
        name: 'pool full, transaction start timeout',
        errorClass: KNOWN,
        prismaCode: 'P2028',
        driverKind: undefined,
        reason: 'Transaction API error: Unable to start a transaction in the given time.',
      },
      {
        name: 'pool full, slot wait timeout',
        errorClass: 'Error',
        prismaCode: undefined,
        driverKind: undefined,
        reason: 'timeout exceeded when trying to connect',
      },
    ]);
  });
});

describe('captureOtherDatabaseFailures', () => {
  it('captures the real shape of a healthy database refusing a request', async () => {
    // Act
    const failures = await captureOtherDatabaseFailures();

    // Assert
    expect(failures.map(shapeOf)).toEqual([
      {
        name: 'unique violation (P2002)',
        errorClass: KNOWN,
        prismaCode: 'P2002',
        driverKind: 'UniqueConstraintViolation',
        sqlState: '23505',
        reason: 'Unique constraint failed on the constraint: `users_email_key`',
      },
      {
        name: 'unique violation in a raw query (P2010)',
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'UniqueConstraintViolation',
        sqlState: '23505',
        reason: expect.stringMatching(/^Raw query failed\. Code: `23505`\./),
      },
      {
        name: 'foreign key violation (P2003)',
        errorClass: KNOWN,
        prismaCode: 'P2003',
        driverKind: 'ForeignKeyConstraintViolation',
        sqlState: '23503',
        reason: 'Foreign key constraint violated on the constraint: `refresh_tokens_user_id_fkey`',
      },
      {
        name: 'record to update not found (P2025)',
        errorClass: KNOWN,
        prismaCode: 'P2025',
        driverKind: undefined,
        reason: expect.stringMatching(/No record was found for an update\.$/),
      },
      {
        name: 'expired interactive transaction (P2028)',
        errorClass: KNOWN,
        prismaCode: 'P2028',
        driverKind: undefined,
        reason: expect.stringMatching(/^Transaction API error: A query cannot be executed on an expired transaction\./),
      },
      {
        name: 'statement cancelled on a user request, raw query',
        errorClass: KNOWN,
        prismaCode: 'P2010',
        driverKind: 'postgres',
        sqlState: QUERY_CANCELED,
        reason: `Raw query failed. Code: \`${QUERY_CANCELED}\`. Message: \`${USER_CANCEL_MESSAGE}\``,
      },
      {
        name: 'validation error',
        errorClass: 'PrismaClientValidationError',
        prismaCode: undefined,
        driverKind: undefined,
        reason: expect.stringMatching(/Invalid value for argument `createdAt`/),
      },
    ]);
  });
});
