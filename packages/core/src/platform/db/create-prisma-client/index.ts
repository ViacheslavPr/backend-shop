import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../../generated/prisma/client.ts';
import type { CreatePrismaClientOptions } from '../types.ts';
import { slowQueryListener } from '../slow-query/index.ts';

/**
 * How long node-postgres may take to open a connection before it gives up (its default is to wait forever, so a host
 * that accepts and never answers would keep every connection it got, one per abandoned /ready probe, until the pool is
 * full). Longer than DATABASE_PING_TIMEOUT_MS: the ping answers /ready first, this frees the connection afterwards.
 */
export const DATABASE_CONNECT_TIMEOUT_MS = 3_000;

/**
 * How far the connect timeout stays past a longer `transactionMaxWaitMs`. pg-pool also applies its connect timeout to
 * waiting for a free pool slot: equal deadlines would leave it to timer order whether $transaction fails with P2028 or
 * with pg-pool's non-Prisma error; this margin makes Prisma's maxWait always fire first.
 */
export const CONNECT_TIMEOUT_PAST_MAX_WAIT_MS = 500;

/**
 * How long an interactive transaction (`$transaction(async (tx) => …)`) may run before Prisma expires it, unless the
 * call or `transactionTimeoutMs` says otherwise (Prisma's own default, named here so the statement timeout can be set
 * against it). An expired transaction is rolled back and its next query fails with P2028: a 500, not a 503.
 */
export const DATABASE_TRANSACTION_TIMEOUT_MS = 5_000;

/**
 * Server-side statement_timeout of every connection a client opens, unless `statementTimeoutMs` says otherwise.
 * PostgreSQL cancels a statement that runs (or waits for a lock) longer, SQLSTATE 57014, and the connection is free
 * again. Strictly below DATABASE_TRANSACTION_TIMEOUT_MS: a statement stuck inside a transaction is cancelled by the
 * server (a 503 worth retrying) before Prisma expires the transaction around it (a 500). Shorter than
 * HTTP_SHUTDOWN_TIMEOUT_MS, so a request in flight ends before a graceful stop is forced. A client with longer
 * transactions (the worker's batch) passes its own pair.
 */
export const DATABASE_STATEMENT_TIMEOUT_MS = 4_000;

/**
 * How far the server-side idle_in_transaction_session_timeout stays past the client's transaction timeout. A live
 * interactive transaction never idles longer than its whole lifetime (Prisma expires it at the transaction timeout),
 * so the setting only ends a session whose transaction the client has already given up but left open: PostgreSQL then
 * terminates it (25P03) and releases its locks. A per-call `$transaction(fn, { timeout })` longer than the client-wide
 * one is not covered by this margin; only tests pass one.
 */
export const IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS = 5_000;

/** The APIs' idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS past their transaction timeout. */
export const DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS =
  DATABASE_TRANSACTION_TIMEOUT_MS + IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS;

/**
 * How long a connection may be silent before the OS sends its first TCP keepalive probe (pg's
 * keepAliveInitialDelayMillis; 0 would leave the OS default, about 2 h on Linux). A peer that vanished without a FIN
 * is then noticed within this delay plus the OS's probe interval and count, not hours later.
 */
export const DATABASE_KEEPALIVE_INITIAL_DELAY_MS = 10_000;

function connectTimeoutMs(transactionMaxWaitMs = 0): number {
  return Math.max(DATABASE_CONNECT_TIMEOUT_MS, transactionMaxWaitMs + CONNECT_TIMEOUT_PAST_MAX_WAIT_MS);
}

/** Statement timeout below the transaction timeout, idle-in-transaction timeout above it; throws otherwise. */
function assertTimeoutOrder(
  timeouts: Required<
    Pick<CreatePrismaClientOptions, 'statementTimeoutMs' | 'transactionTimeoutMs' | 'idleInTransactionTimeoutMs'>
  >,
): void {
  const { statementTimeoutMs, transactionTimeoutMs, idleInTransactionTimeoutMs } = timeouts;
  if (statementTimeoutMs >= transactionTimeoutMs) {
    throw new Error(
      `statementTimeoutMs (${String(statementTimeoutMs)}) must be below transactionTimeoutMs (${String(transactionTimeoutMs)})`,
    );
  }
  if (idleInTransactionTimeoutMs <= transactionTimeoutMs) {
    throw new Error(
      `idleInTransactionTimeoutMs (${String(idleInTransactionTimeoutMs)}) must be above transactionTimeoutMs (${String(transactionTimeoutMs)})`,
    );
  }
}

/**
 * A Prisma client over node-postgres. `transactionMaxWaitMs` is how long `$transaction` may wait to
 * get a connection before it fails with P2028; Prisma's default (2000 ms) applies when it is omitted.
 * `transactionTimeoutMs` is the interactive-transaction timeout of every `$transaction` that sets none
 * (DATABASE_TRANSACTION_TIMEOUT_MS by default). `statementTimeoutMs` is the statement_timeout every connection starts
 * with (DATABASE_STATEMENT_TIMEOUT_MS by default) and must be below `transactionTimeoutMs`;
 * `set_config('statement_timeout', …, true)` inside a transaction still overrides it for that transaction only.
 * `idleInTransactionTimeoutMs` is the idle_in_transaction_session_timeout of every connection (IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS
 * past `transactionTimeoutMs` by default) and must be above `transactionTimeoutMs`. Every connection has TCP keepalive
 * on, first probe after DATABASE_KEEPALIVE_INITIAL_DELAY_MS.
 * The invariant (statement_timeout below the transaction timeout) holds for client-wide values only: a per-call
 * `$transaction(fn, { timeout })` below `statementTimeoutMs` would bypass it, and no code passes one.
 * With `slowQueries`, every statement longer than its thresholdMs is logged at warn (slow-query). The cost is per
 * statement: Prisma builds a 'query' event (SQL text, serialized parameters, duration) for each one and calls the
 * listener, which compares one number and writes nothing below the threshold. Every app passes it.
 */
export function createPrismaClient(
  connectionString: string | undefined = process.env['DATABASE_URL'],
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  if (connectionString === undefined || connectionString === '') {
    throw new Error('DATABASE_URL is not set');
  }
  const {
    transactionMaxWaitMs,
    transactionTimeoutMs = DATABASE_TRANSACTION_TIMEOUT_MS,
    statementTimeoutMs = DATABASE_STATEMENT_TIMEOUT_MS,
    idleInTransactionTimeoutMs = transactionTimeoutMs + IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS,
  } = options;
  assertTimeoutOrder({ statementTimeoutMs, transactionTimeoutMs, idleInTransactionTimeoutMs });
  const adapter = new PrismaPg({
    connectionString,
    connectionTimeoutMillis: connectTimeoutMs(transactionMaxWaitMs),
    // Both sent in the startup packet: the session has them before its first statement, no extra round trip.
    statement_timeout: statementTimeoutMs,
    idle_in_transaction_session_timeout: idleInTransactionTimeoutMs,
    // TCP keepalive: a connection whose peer vanished without a FIN is noticed and dropped, instead of staying in the
    // pool until a query hangs on it. The first probe follows DATABASE_KEEPALIVE_INITIAL_DELAY_MS of silence.
    keepAlive: true,
    keepAliveInitialDelayMillis: DATABASE_KEEPALIVE_INITIAL_DELAY_MS,
  });
  const maxWait = transactionMaxWaitMs === undefined ? {} : { maxWait: transactionMaxWaitMs };
  const transactionOptions = { timeout: transactionTimeoutMs, ...maxWait };
  if (options.slowQueries === undefined) return new PrismaClient({ adapter, transactionOptions });
  const client = new PrismaClient({ adapter, transactionOptions, log: [{ emit: 'event', level: 'query' }] });
  client.$on('query', slowQueryListener(options.slowQueries));
  return client;
}
