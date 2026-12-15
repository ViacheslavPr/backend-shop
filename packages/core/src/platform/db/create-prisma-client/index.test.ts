import { Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toDbErrorInfo } from '../../../testing/db/db-error/index.ts';
import { POOL_SIZE } from '../../../testing/db/pool/index.ts';
import { testDatabaseUrl, truncateAll } from '../../../testing/db/truncate/index.ts';
import { databaseUrlOnPort } from '../../../testing/db/unreachable-url/index.ts';
import { startSilentServer } from '../../../testing/http/silent-server/index.ts';
import { timed } from '../../../testing/timed/index.ts';
import {
  TEST_LOCK_HELD_PAST_TRANSACTION_MS,
  TEST_SCALED_STATEMENT_TIMEOUT_MS,
  TEST_SCALED_TRANSACTION_TIMEOUT_MS,
  TEST_STATEMENT_TIMEOUT_MS,
  TEST_TX_TIMEOUT_MS,
  TEST_WAIT_MS,
  TIMEOUT_SLACK_MS,
} from '../../../testing/timeouts/index.ts';
import {
  DATABASE_CONNECT_TIMEOUT_MS,
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DATABASE_KEEPALIVE_INITIAL_DELAY_MS,
  DATABASE_STATEMENT_TIMEOUT_MS,
  DATABASE_TRANSACTION_TIMEOUT_MS,
  IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS,
  createPrismaClient,
} from './index.ts';
import { QUERY_CANCELED, isStatementTimeout } from '../db-unavailable/index.ts';
import { STATEMENT_TIMEOUT_MESSAGE } from '../../../testing/db/statement-timeout/index.ts';
import { withProductRowLocked } from '../../../testing/product-row-lock/index.ts';
import { seedProducts } from '../../../testing/domain-helpers/index.ts';
import { queryWithStatementTimeout } from '../query-with-statement-timeout/index.ts';
import { DATABASE_PING_TIMEOUT_MS } from '../ping-database/index.ts';
import { deferred } from '../../../testing/deferred/index.ts';
import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import type { CreatePrismaClientOptions } from '../types.ts';
import type { Timed } from '../../../testing/types.ts';
import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { rejectionOf } from '../../../testing/rejection-of/index.ts';

// transactionMaxWaitMs is how long $transaction waits for a pool connection. The pool of PrismaPg holds
// 10 connections, so 10 open transactions make the 11th wait; it must fail with P2028 after maxWait.

const SHORT_MAX_WAIT_MS = 300;
const PRISMA_DEFAULT_MAX_WAIT_MS = 2_000;
/** Timers may fire slightly before the deadline; the bounds below allow for it. */
const SHORT_WAIT_EARLY_SLACK_MS = 50;
const DEFAULT_WAIT_EARLY_SLACK_MS = 100;
/** The short wait must end at least a quarter of the default wait before it, or the option had no effect. */
const DEFAULT_WAIT_MARGIN_MS = PRISMA_DEFAULT_MAX_WAIT_MS / 4;
/** A loaded machine may end the default wait late; half of it still tells 2 s from any other wait. */
const DEFAULT_WAIT_LATE_SLACK_MS = PRISMA_DEFAULT_MAX_WAIT_MS / 2;
/** More queries than the pool holds: the ones past the pool size wait for a slot, not for a connect. */
const QUERIES_PAST_POOL_SIZE = POOL_SIZE + 2;
/** A transaction wait longer than the connect timeout, which pg-pool also applies to waiting for a pool slot. */
const LONGER_THAN_CONNECT_MAX_WAIT_MS = DATABASE_CONNECT_TIMEOUT_MS + SHORT_MAX_WAIT_MS;
/** After every query failed, how long the test keeps watching for a connection opened late. */
const LATE_CONNECTION_SETTLE_MS = TIMEOUT_SLACK_MS;
/** A connection opened late, as a slot waiter gave up, ends by its own connect timeout. */
const LATE_CONNECTIONS_END_MS = DATABASE_CONNECT_TIMEOUT_MS + TIMEOUT_SLACK_MS;
/**
 * What Prisma surfaces, unwrapped, when node-postgres gives up: a query that got a pool slot and a socket but no
 * answer in time, and a query that waited for a pool slot for the same timeout (pg-pool applies it to both).
 */
const NEW_CONNECTION_TIMEOUT_MESSAGE = 'Connection terminated due to connection timeout';
const POOL_SLOT_TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

/** What a $transaction that could not get a connection rejected with, and how long it waited. */
interface TransactionFailure {
  readonly failure: unknown;
  readonly elapsedMs: number;
}

const clients: PrismaClient[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(clients.splice(0).map(async (created) => created.$disconnect()));
});

function client(options?: CreatePrismaClientOptions, url: string = testDatabaseUrl): PrismaClient {
  const created = createPrismaClient(url, options);
  clients.push(created);
  return created;
}

/** A transaction that holds its connection until `released`; `opened` resolves once it has the connection. */
function holdConnection(
  prisma: PrismaClient,
  released: Promise<void>,
): { readonly opened: Promise<void>; readonly finished: Promise<void> } {
  let markOpened: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    markOpened = resolve;
  });
  const finished = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1`;
      markOpened();
      await released;
    },
    { maxWait: TEST_WAIT_MS, timeout: TEST_TX_TIMEOUT_MS },
  );
  return { opened, finished };
}

/** The message of a rejection that must be a plain Error; anything else fails the test. */
function messageOf(failure: unknown): string {
  if (!(failure instanceof Error)) {
    throw new Error('Expected an Error', { cause: failure });
  }
  return failure.message;
}

/** Sorted messages: `connectTimeouts` new-connection timeouts and `slotWaits` pool-slot timeouts. */
function expectedMessages(connectTimeouts: number, slotWaits: number): string[] {
  return [
    ...Array.from({ length: connectTimeouts }, () => NEW_CONNECTION_TIMEOUT_MESSAGE),
    ...Array.from({ length: slotWaits }, () => POOL_SLOT_TIMEOUT_MESSAGE),
  ].toSorted();
}

/** Runs `count` queries at once and reports how each one failed, and after how long. */
async function failingQueries(prisma: PrismaClient, count: number): Promise<Timed<unknown>[]> {
  const queries = Array.from({ length: count }, async () => timed(async () => rejectionOf(prisma.$queryRaw`SELECT 1`)));
  return Promise.all(queries);
}

function expectEndedByConnectTimeout(outcomes: readonly Timed<unknown>[], expected: readonly string[]): void {
  expect(outcomes.map(({ result }) => messageOf(result)).toSorted()).toEqual(expected);
  for (const { elapsedMs } of outcomes) {
    expect(elapsedMs).toBeGreaterThanOrEqual(DATABASE_CONNECT_TIMEOUT_MS - SHORT_WAIT_EARLY_SLACK_MS);
    expect(elapsedMs).toBeLessThan(DATABASE_CONNECT_TIMEOUT_MS + TIMEOUT_SLACK_MS);
  }
}

/** How one more $transaction fails, and after how long. */
async function timeTransactionFailure(prisma: PrismaClient): Promise<TransactionFailure> {
  const started = Date.now();
  const failure = await rejectionOf(prisma.$transaction(async (tx) => tx.$queryRaw`SELECT 1`));
  return { failure, elapsedMs: Date.now() - started };
}

/** Fills the pool with open transactions, then measures how long the next $transaction takes to fail. */
async function waitOfOneTransactionTooMany(prisma: PrismaClient): Promise<TransactionFailure> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holders = Array.from({ length: POOL_SIZE }, () => holdConnection(prisma, released));
  await Promise.all(holders.map(async (holder) => holder.opened));
  try {
    return await timeTransactionFailure(prisma);
  } finally {
    release();
    await Promise.all(holders.map(async (holder) => holder.finished));
  }
}

describe('createPrismaClient transactionMaxWaitMs', () => {
  it('a transaction that cannot get a connection fails with P2028 after the given wait', async () => {
    // Act
    const { failure, elapsedMs } = await waitOfOneTransactionTooMany(
      client({ transactionMaxWaitMs: SHORT_MAX_WAIT_MS }),
    );

    // Assert
    expect(toDbErrorInfo(failure).prismaCode).toBe('P2028');
    expect(elapsedMs).toBeGreaterThanOrEqual(SHORT_MAX_WAIT_MS - SHORT_WAIT_EARLY_SLACK_MS);
    expect(elapsedMs).toBeLessThan(PRISMA_DEFAULT_MAX_WAIT_MS - DEFAULT_WAIT_MARGIN_MS);
  });

  it("without the option, Prisma's default wait of 2 s applies", async () => {
    // Act
    const { failure, elapsedMs } = await waitOfOneTransactionTooMany(client());

    // Assert
    expect(toDbErrorInfo(failure).prismaCode).toBe('P2028');
    expect(elapsedMs).toBeGreaterThanOrEqual(PRISMA_DEFAULT_MAX_WAIT_MS - DEFAULT_WAIT_EARLY_SLACK_MS);
    expect(elapsedMs).toBeLessThan(PRISMA_DEFAULT_MAX_WAIT_MS + DEFAULT_WAIT_LATE_SLACK_MS);
  });

  it('a wait longer than the connect timeout is not cut by it: the transaction still fails with P2028 after its own wait', async () => {
    // Act
    const { failure, elapsedMs } = await waitOfOneTransactionTooMany(
      client({ transactionMaxWaitMs: LONGER_THAN_CONNECT_MAX_WAIT_MS }),
    );

    // Assert
    expect(toDbErrorInfo(failure).prismaCode).toBe('P2028');
    expect(elapsedMs).toBeGreaterThanOrEqual(LONGER_THAN_CONNECT_MAX_WAIT_MS - SHORT_WAIT_EARLY_SLACK_MS);
    expect(elapsedMs).toBeLessThan(LONGER_THAN_CONNECT_MAX_WAIT_MS + DEFAULT_WAIT_LATE_SLACK_MS);
  });

  it('throws when no connection string is given', () => {
    expect(() => createPrismaClient('')).toThrow('DATABASE_URL is not set');
  });
});

describe('createPrismaClient connect timeout', () => {
  it('ends every query against a host that accepts and never answers: the pool by the connect timeout, the rest by the slot wait', async () => {
    // Arrange: without a connect timeout each query would hold a pool slot forever and the rest would queue forever.
    const server = await startSilentServer();
    const prisma = client({}, databaseUrlOnPort(server.port));
    try {
      // Act
      const outcomes = await failingQueries(prisma, QUERIES_PAST_POOL_SIZE);

      // Assert
      expectEndedByConnectTimeout(outcomes, expectedMessages(POOL_SIZE, QUERIES_PAST_POOL_SIZE - POOL_SIZE));
      // A slot freed by a connect timeout an instant before a waiter's own timeout fires starts one connection for it
      // (pg-pool keeps it after the waiter gave up): at most one per waiter, never more.
      await sleep(LATE_CONNECTION_SETTLE_MS);
      expect(server.acceptedConnections()).toBeGreaterThanOrEqual(POOL_SIZE);
      expect(server.acceptedConnections()).toBeLessThanOrEqual(QUERIES_PAST_POOL_SIZE);
    } finally {
      await server.close();
    }
  });

  it('a connection opened late for a waiter that gave up ends by the connect timeout too: the whole pool is free again', async () => {
    // Arrange
    const server = await startSilentServer();
    const prisma = client({}, databaseUrlOnPort(server.port));
    try {
      await failingQueries(prisma, QUERIES_PAST_POOL_SIZE);
      await sleep(LATE_CONNECTIONS_END_MS);
      const acceptedBefore = server.acceptedConnections();

      // Act
      const outcomes = await failingQueries(prisma, POOL_SIZE);

      // Assert: every query got a slot of its own (no slot wait), and with no waiter no connection opens late.
      expectEndedByConnectTimeout(outcomes, expectedMessages(POOL_SIZE, 0));
      expect(server.acceptedConnections()).toBe(acceptedBefore + POOL_SIZE);
      await sleep(LATE_CONNECTION_SETTLE_MS);
      expect(server.acceptedConnections()).toBe(acceptedBefore + POOL_SIZE);
    } finally {
      await server.close();
    }
  });
});

/** The statement_timeout of the session that runs this query, in ms (pg_settings reports the base unit). */
async function sessionStatementTimeoutMs(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRaw<
    { setting: string }[]
  >`SELECT setting FROM pg_settings WHERE name = 'statement_timeout'`;
  return Number(rows[0]?.setting);
}

// $executeRaw: pg_sleep returns void, a column type the adapter cannot read back.
async function sleepFor(prisma: PrismaClient, ms: number): Promise<void> {
  await prisma.$executeRaw`SELECT pg_sleep(${ms / MS_PER_SECOND})`;
}

describe('createPrismaClient statement timeout', () => {
  it('opens every connection with DATABASE_STATEMENT_TIMEOUT_MS (4 s) unless told otherwise', async () => {
    // Act
    const setting = await sessionStatementTimeoutMs(client());

    // Assert
    expect([DATABASE_STATEMENT_TIMEOUT_MS, setting]).toEqual([4_000, 4_000]);
  });

  it('opens every connection of the pool with the given statementTimeoutMs', async () => {
    // Arrange: concurrent transactions each hold a connection of their own.
    const prisma = client({ statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS });
    const release = deferred();
    const settings: number[] = [];

    // Act
    const holders = Array.from({ length: POOL_SIZE }, async () =>
      prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<{ setting: string; pid: number }[]>`
            SELECT setting, pg_backend_pid() AS pid FROM pg_settings WHERE name = 'statement_timeout'`;
          settings.push(Number(rows[0]?.setting));
          if (settings.length === POOL_SIZE) {
            release.resolve();
          }
          await release.promise;
          return rows[0]?.pid;
        },
        { maxWait: TEST_WAIT_MS, timeout: TEST_TX_TIMEOUT_MS },
      ),
    );
    const pids = await Promise.all(holders);

    // Assert
    expect(new Set(pids).size).toBe(POOL_SIZE);
    expect(settings).toEqual(Array.from({ length: POOL_SIZE }, () => TEST_STATEMENT_TIMEOUT_MS));
  });

  it('PostgreSQL cancels a statement that outlives the timeout with 57014, and the connection serves the next query', async () => {
    // Arrange
    const prisma = client({ statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS });

    // Act
    const { result: failure, elapsedMs } = await timed(async () =>
      rejectionOf(sleepFor(prisma, TEST_STATEMENT_TIMEOUT_MS * 4)),
    );
    const next = await prisma.$queryRaw<{ one: number }[]>`SELECT 1 AS one`;

    // Assert
    expect(toDbErrorInfo(failure)).toEqual({
      prismaCode: 'P2010',
      kind: 'postgres',
      pgCode: QUERY_CANCELED,
      constraint: undefined,
      pgMessage: STATEMENT_TIMEOUT_MESSAGE,
    });
    expect(elapsedMs).toBeGreaterThanOrEqual(TEST_STATEMENT_TIMEOUT_MS - SHORT_WAIT_EARLY_SLACK_MS);
    expect(elapsedMs).toBeLessThan(TEST_STATEMENT_TIMEOUT_MS + TIMEOUT_SLACK_MS);
    expect(next).toEqual([{ one: 1 }]);
  });

  it('lets a statement that ends within the timeout finish', async () => {
    // Arrange
    const prisma = client({ statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS });

    // Act + Assert
    await expect(sleepFor(prisma, TEST_STATEMENT_TIMEOUT_MS / 3)).resolves.toBeUndefined();
  });

  it('the ping-style SET LOCAL overrides it inside its transaction only: the connection keeps the client timeout', async () => {
    // Arrange: queries run one after another, so the pool opens one connection and the plain query reuses it.
    const prisma = client({ statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS });

    // Act
    const inside = await queryWithStatementTimeout(
      prisma,
      prisma.$queryRaw<{ setting: string }[]>`SELECT setting FROM pg_settings WHERE name = 'statement_timeout'`,
      DATABASE_PING_TIMEOUT_MS,
    );
    const after = await sessionStatementTimeoutMs(prisma);

    // Assert
    expect([Number(inside[0]?.setting), after]).toEqual([DATABASE_PING_TIMEOUT_MS, TEST_STATEMENT_TIMEOUT_MS]);
  });
});

async function sessionIdleInTransactionTimeoutMs(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRaw<{ setting: string }[]>`
    SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout'`;
  return Number(rows[0]?.setting);
}

describe('createPrismaClient idle-in-transaction timeout', () => {
  it('stays past the transaction timeout, so it only ends a session whose transaction Prisma has already given up', () => {
    // Assert
    expect([
      DATABASE_TRANSACTION_TIMEOUT_MS,
      IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS,
      DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    ]).toEqual([5_000, 5_000, 10_000]);
    expect(DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBeGreaterThan(DATABASE_TRANSACTION_TIMEOUT_MS);
  });

  it('opens every connection with DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS (10 s) unless told otherwise', async () => {
    // Act
    const setting = await sessionIdleInTransactionTimeoutMs(client());

    // Assert
    expect(setting).toBe(DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS);
  });

  it('follows a longer transactionTimeoutMs: the default stays IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS past it', async () => {
    // Act
    const setting = await sessionIdleInTransactionTimeoutMs(client({ transactionTimeoutMs: TEST_TX_TIMEOUT_MS }));

    // Assert
    expect(setting).toBe(TEST_TX_TIMEOUT_MS + IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS);
  });

  it('opens every connection with the given idleInTransactionTimeoutMs', async () => {
    // Arrange
    const idleInTransactionTimeoutMs = DATABASE_TRANSACTION_TIMEOUT_MS + 1;

    // Act
    const setting = await sessionIdleInTransactionTimeoutMs(client({ idleInTransactionTimeoutMs }));

    // Assert
    expect(setting).toBe(idleInTransactionTimeoutMs);
  });

  it('refuses an idle-in-transaction timeout equal to the transaction timeout (the first invalid value)', () => {
    // Act + Assert
    expect(() =>
      createPrismaClient(testDatabaseUrl, { idleInTransactionTimeoutMs: DATABASE_TRANSACTION_TIMEOUT_MS }),
    ).toThrow(
      new Error(
        `idleInTransactionTimeoutMs (${String(DATABASE_TRANSACTION_TIMEOUT_MS)}) must be above transactionTimeoutMs (${String(DATABASE_TRANSACTION_TIMEOUT_MS)})`,
      ),
    );
  });
});

describe('createPrismaClient TCP keepalive', () => {
  it('probes after DATABASE_KEEPALIVE_INITIAL_DELAY_MS (10 s) of silence, not after the OS default of about 2 h', () => {
    expect(DATABASE_KEEPALIVE_INITIAL_DELAY_MS).toBe(10_000);
  });

  it('turns on TCP keepalive with DATABASE_KEEPALIVE_INITIAL_DELAY_MS on the socket of every connection it opens', async () => {
    // Arrange: observe the socket call node-postgres makes; the call still goes through.
    const setKeepAlive = vi.spyOn(Socket.prototype, 'setKeepAlive');

    // Act
    await client().$queryRaw`SELECT 1`;

    // Assert
    expect(setKeepAlive.mock.calls).toEqual([[true, DATABASE_KEEPALIVE_INITIAL_DELAY_MS]]);
  });
});

describe('createPrismaClient transaction timeout', () => {
  const SCALED = {
    statementTimeoutMs: TEST_SCALED_STATEMENT_TIMEOUT_MS,
    transactionTimeoutMs: TEST_SCALED_TRANSACTION_TIMEOUT_MS,
  };
  const PRODUCT = { id: 1, name: 'Locked', priceMinor: 100 } as const;

  it('keeps the statement timeout strictly below the interactive-transaction timeout, in production and scaled down', () => {
    // Assert: a statement cancelled by PostgreSQL ends as a 503 only if the transaction has not expired first.
    expect([DATABASE_STATEMENT_TIMEOUT_MS, DATABASE_TRANSACTION_TIMEOUT_MS]).toEqual([4_000, 5_000]);
    expect(DATABASE_STATEMENT_TIMEOUT_MS).toBeLessThan(DATABASE_TRANSACTION_TIMEOUT_MS);
    expect(TEST_SCALED_STATEMENT_TIMEOUT_MS / TEST_SCALED_TRANSACTION_TIMEOUT_MS).toBe(
      DATABASE_STATEMENT_TIMEOUT_MS / DATABASE_TRANSACTION_TIMEOUT_MS,
    );
  });

  it.each([
    [
      'equal to',
      { statementTimeoutMs: DATABASE_TRANSACTION_TIMEOUT_MS },
      DATABASE_TRANSACTION_TIMEOUT_MS,
      DATABASE_TRANSACTION_TIMEOUT_MS,
    ],
    [
      'above',
      { statementTimeoutMs: TEST_STATEMENT_TIMEOUT_MS, transactionTimeoutMs: TEST_STATEMENT_TIMEOUT_MS / 2 },
      TEST_STATEMENT_TIMEOUT_MS,
      TEST_STATEMENT_TIMEOUT_MS / 2,
    ],
  ] as const)('refuses a statement timeout %s the transaction timeout', (_name, options, statement, transaction) => {
    // Act + Assert
    expect(() => createPrismaClient(testDatabaseUrl, options)).toThrow(
      new Error(
        `statementTimeoutMs (${String(statement)}) must be below transactionTimeoutMs (${String(transaction)})`,
      ),
    );
  });

  it('expires an interactive transaction that gives no timeout of its own after transactionTimeoutMs', async () => {
    // Arrange
    const prisma = client(SCALED);

    // Act
    const failure = await rejectionOf(
      prisma.$transaction(async (tx) => {
        await sleep(TEST_SCALED_TRANSACTION_TIMEOUT_MS + TIMEOUT_SLACK_MS);
        return tx.user.count();
      }),
    );

    // Assert
    expect(failure).toMatchObject({
      code: 'P2028',
      message: expect.stringContaining('A query cannot be executed on an expired transaction'),
    });
  });

  // Prisma 7.10 does not abort a query in flight when its transaction expires: the query runs on until PostgreSQL
  // ends it. So the ratio decides the outcome only for a lock released after the transaction expired: a statement
  // timeout below the transaction timeout has cancelled the statement by then (57014, a 503); one above it lets the
  // statement get the lock on an expired transaction, whose commit fails with P2028 (a 500).
  it('at the production ratio scaled down, a lock held past the transaction timeout ends in a statement timeout, not an expired transaction', async () => {
    // Arrange
    await truncateAll();
    await seedProducts([PRODUCT]);
    const prisma = client(SCALED);

    // Act
    const { failure } = await withProductRowLocked(PRODUCT.id, async () => {
      const failing = rejectionOf(
        prisma.$transaction(async (tx) => tx.$queryRaw`SELECT id FROM products WHERE id = ${PRODUCT.id} FOR UPDATE`),
      );
      await sleep(TEST_LOCK_HELD_PAST_TRANSACTION_MS);
      return { failure: failing };
    });

    // Assert
    expect(isStatementTimeout(await failure)).toBe(true);
  });
});
