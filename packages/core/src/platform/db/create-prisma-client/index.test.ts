import { afterEach, describe, expect, it } from 'vitest';
import { captureRejection, toDbErrorInfo } from '../../../testing/db/db-error/index.ts';
import { testDatabaseUrl } from '../../../testing/db/truncate/index.ts';
import { TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../../testing/timeouts/index.ts';
import { createPrismaClient } from './index.ts';
import type { CreatePrismaClientOptions } from '../types.ts';
import type { PrismaClient } from '../../../../generated/prisma/client.ts';

// transactionMaxWaitMs is how long $transaction waits for a pool connection. The pool of PrismaPg holds
// 10 connections, so 10 open transactions make the 11th wait; it must fail with P2028 after maxWait.

const POOL_SIZE = 10;
const SHORT_MAX_WAIT_MS = 300;
const PRISMA_DEFAULT_MAX_WAIT_MS = 2_000;
/** Timers may fire slightly before the deadline; the bounds below allow for it. */
const SHORT_WAIT_EARLY_SLACK_MS = 50;
const DEFAULT_WAIT_EARLY_SLACK_MS = 100;
/** The short wait must end at least a quarter of the default wait before it, or the option had no effect. */
const DEFAULT_WAIT_MARGIN_MS = PRISMA_DEFAULT_MAX_WAIT_MS / 4;
/** A loaded machine may end the default wait late; half of it still tells 2 s from any other wait. */
const DEFAULT_WAIT_LATE_SLACK_MS = PRISMA_DEFAULT_MAX_WAIT_MS / 2;

/** What a $transaction that could not get a connection rejected with, and how long it waited. */
interface TransactionFailure {
  readonly failure: unknown;
  readonly elapsedMs: number;
}

const clients: PrismaClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.$disconnect()));
});

function client(options?: CreatePrismaClientOptions): PrismaClient {
  const created = createPrismaClient(testDatabaseUrl, options);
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

/** How one more $transaction fails, and after how long. */
async function timeTransactionFailure(prisma: PrismaClient): Promise<TransactionFailure> {
  const started = Date.now();
  const failure = await captureRejection(prisma.$transaction(async (tx) => tx.$queryRaw`SELECT 1`));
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

  it('throws when no connection string is given', () => {
    expect(() => createPrismaClient('')).toThrow('DATABASE_URL is not set');
  });
});
