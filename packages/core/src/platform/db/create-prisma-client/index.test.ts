import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { toDbErrorInfo } from '../../../testing/db/db-error/index.ts';
import { POOL_SIZE } from '../../../testing/db/pool/index.ts';
import { testDatabaseUrl } from '../../../testing/db/truncate/index.ts';
import { databaseUrlOnPort } from '../../../testing/db/unreachable-url/index.ts';
import { startSilentServer } from '../../../testing/http/silent-server/index.ts';
import { timed } from '../../../testing/timed/index.ts';
import { TEST_TX_TIMEOUT_MS, TEST_WAIT_MS, TIMEOUT_SLACK_MS } from '../../../testing/timeouts/index.ts';
import { DATABASE_CONNECT_TIMEOUT_MS, createPrismaClient } from './index.ts';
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
  await Promise.all(clients.splice(0).map(async (client) => client.$disconnect()));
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
    const { failure, elapsedMs } = await waitOfOneTransactionTooMany(client({ transactionMaxWaitMs: SHORT_MAX_WAIT_MS }));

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
    const { failure, elapsedMs } = await waitOfOneTransactionTooMany(client({ transactionMaxWaitMs: LONGER_THAN_CONNECT_MAX_WAIT_MS }));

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
