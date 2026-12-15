import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE_STATEMENT_TIMEOUT_MS } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import {
  STATEMENT_TIMEOUT_MESSAGE,
  TEST_SCALED_STATEMENT_TIMEOUT_MS,
  rejectionOf,
  testDatabaseUrl,
  truncateAll,
} from '@orders/core/testing';
import { BATCH_TRANSACTION_TIMEOUT_MS, processBatch } from '../process-batch/index.ts';
import { WORKER_STATEMENT_TIMEOUT_MS, createWorkerPrismaClient } from './index.ts';
import { buildTestWorker } from '../../../testing/build-test-worker/index.ts';
import { holdOutboxLock } from '../../../testing/outbox-lock/index.ts';
import { insertRawEvent, readOutbox } from '../../../testing/outbox-rows/index.ts';
import type { OutboxLock, TestWorker } from '../../../testing/types.ts';

/** The batch transaction timeout scaled down with TEST_SCALED_STATEMENT_TIMEOUT_MS at the worker's production ratio. */
const SCALED_BATCH_TRANSACTION_TIMEOUT_MS =
  (TEST_SCALED_STATEMENT_TIMEOUT_MS * BATCH_TRANSACTION_TIMEOUT_MS) / WORKER_STATEMENT_TIMEOUT_MS;
/** Past the scaled transaction timeout by as much as the statement timeout is below it. */
const LOCK_HELD_PAST_TRANSACTION_MS = 2 * SCALED_BATCH_TRANSACTION_TIMEOUT_MS - TEST_SCALED_STATEMENT_TIMEOUT_MS;

const clients: PrismaClient[] = [];
const workers: TestWorker[] = [];
let lock: OutboxLock | undefined;

beforeEach(async () => {
  await truncateAll();
});

afterEach(async () => {
  await lock?.release();
  lock = undefined;
  await Promise.all(clients.splice(0).map(async (client) => client.$disconnect()));
  await Promise.all(workers.splice(0).map(async (worker) => worker.close()));
});

describe('createWorkerPrismaClient', () => {
  it("keeps the statement timeout strictly below the batch transaction timeout, both above the APIs' statement timeout", () => {
    // Assert: a stuck statement is cancelled by the server (a failed batch, retried) before the transaction expires.
    expect([WORKER_STATEMENT_TIMEOUT_MS, BATCH_TRANSACTION_TIMEOUT_MS]).toEqual([25_000, 30_000]);
    expect(WORKER_STATEMENT_TIMEOUT_MS).toBeLessThan(BATCH_TRANSACTION_TIMEOUT_MS);
    expect(WORKER_STATEMENT_TIMEOUT_MS).toBeGreaterThan(DATABASE_STATEMENT_TIMEOUT_MS);
  });

  it("opens its connections with WORKER_STATEMENT_TIMEOUT_MS, not the APIs' default", async () => {
    // Arrange
    const prisma = createWorkerPrismaClient(testDatabaseUrl);
    clients.push(prisma);

    // Act
    const rows = await prisma.$queryRaw<
      { setting: string }[]
    >`SELECT setting FROM pg_settings WHERE name = 'statement_timeout'`;

    // Assert
    expect(rows.map(({ setting }) => Number(setting))).toEqual([WORKER_STATEMENT_TIMEOUT_MS]);
  });

  // Prisma does not abort a query in flight when its transaction expires. With the lock released after the
  // transaction expired, only a statement timeout below the transaction timeout has already ended the claim; one above
  // it would let the claim through on an expired transaction and fail the batch with P2028 instead.
  it('at the production ratio scaled down, a claim waiting on a lock held past the transaction timeout fails with a statement timeout and changes nothing', async () => {
    // Arrange
    const worker = buildTestWorker({
      statementTimeoutMs: TEST_SCALED_STATEMENT_TIMEOUT_MS,
      transactionTimeoutMs: SCALED_BATCH_TRANSACTION_TIMEOUT_MS,
    });
    workers.push(worker);
    await insertRawEvent({ type: 'order.created', payload: {} });
    const before = await readOutbox();
    lock = await holdOutboxLock();

    // Act
    const failing = rejectionOf(processBatch(worker.deps, worker.settings));
    await sleep(LOCK_HELD_PAST_TRANSACTION_MS);
    await lock.release();
    lock = undefined;
    const failure = await failing;

    // Assert
    expect(failure).toMatchObject({
      message: expect.stringContaining(`Code: \`57014\`. Message: \`${STATEMENT_TIMEOUT_MESSAGE}\``),
    });
    expect(await readOutbox()).toEqual(before);
  });
});
