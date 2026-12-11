import { testPrisma } from '@orders/database/testing';
import { claimBatch } from '../../src/outbox/store/claim-batch.ts';
import type { OutboxRow } from '../../src/types.ts';

const ALL_ROWS = { batchSize: 1000, maxAttempts: 5 };

// Reads the outbox the way the worker does: through claimBatch, in (occurred_at, id) order.
export async function claimAll(): Promise<OutboxRow[]> {
  return testPrisma.$transaction((tx) => claimBatch(tx, ALL_ROWS));
}
