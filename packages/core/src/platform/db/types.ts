import type { Prisma, PrismaClient } from '../../../generated/prisma/client.ts';
import type { SlowOperationLogging } from '../logger/types.ts';

/** Effects injected into every scenario; business-logic never creates its own connection. */
export interface Deps {
  readonly prisma: PrismaClient;
}

export type Tx = Prisma.TransactionClient;

/** A parameterised SQL fragment (Prisma.sql); lets module types name one without importing Prisma. */
export type SqlFragment = Prisma.Sql;

/** Options of createPrismaClient. */
export interface CreatePrismaClientOptions {
  /** How long `$transaction` may wait for a connection, in ms (Prisma default: 2000). */
  readonly transactionMaxWaitMs?: number;
  /** Timeout of every interactive transaction that sets none, in ms (default: DATABASE_TRANSACTION_TIMEOUT_MS). */
  readonly transactionTimeoutMs?: number;
  /** statement_timeout of every connection, in ms (default: DATABASE_STATEMENT_TIMEOUT_MS); below transactionTimeoutMs. */
  readonly statementTimeoutMs?: number;
  /**
   * idle_in_transaction_session_timeout of every connection, in ms (default: IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS past
   * transactionTimeoutMs); above transactionTimeoutMs.
   */
  readonly idleInTransactionTimeoutMs?: number;
  /** Warn about every statement that runs longer than thresholdMs (SQL text and durationMs, never parameters). */
  readonly slowQueries?: SlowOperationLogging;
}

/** A PrismaClientKnownRequestError recognized by its name and code, without loading the Prisma runtime. */
export type PrismaKnownErrorLike = Error & { readonly code: string };
