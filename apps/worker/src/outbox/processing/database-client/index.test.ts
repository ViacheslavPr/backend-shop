import { afterEach, describe, expect, it } from 'vitest';
import { DATABASE_STATEMENT_TIMEOUT_MS } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import { testDatabaseUrl } from '@orders/core/testing';
import { BATCH_TRANSACTION_TIMEOUT_MS } from '../process-batch/index.ts';
import { WORKER_STATEMENT_TIMEOUT_MS, createWorkerPrismaClient } from './index.ts';

const clients: PrismaClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.$disconnect()));
});

describe('createWorkerPrismaClient', () => {
  it('gives a statement as long as the batch transaction: the server never cancels what the transaction still allows', () => {
    // Assert
    expect(WORKER_STATEMENT_TIMEOUT_MS).toBe(BATCH_TRANSACTION_TIMEOUT_MS);
    expect(WORKER_STATEMENT_TIMEOUT_MS).toBeGreaterThan(DATABASE_STATEMENT_TIMEOUT_MS);
  });

  it('opens its connections with WORKER_STATEMENT_TIMEOUT_MS, not the APIs\' default', async () => {
    // Arrange
    const prisma = createWorkerPrismaClient(testDatabaseUrl);
    clients.push(prisma);

    // Act
    const rows = await prisma.$queryRaw<{ setting: string }[]>`SELECT setting FROM pg_settings WHERE name = 'statement_timeout'`;

    // Assert
    expect(rows.map(({ setting }) => Number(setting))).toEqual([WORKER_STATEMENT_TIMEOUT_MS]);
  });
});
