import { testPrisma } from '@orders/core/testing';
import { claimBatch } from '../../outbox/store/claim-batch/index.ts';
import type { OutboxRow } from '../../types.ts';

const ALL_ROWS = { batchSize: 1000, maxAttempts: 5 };

// Reads the outbox the way the worker does: through claimBatch, in (occurred_at, id) order.
export async function claimAll(): Promise<OutboxRow[]> {
  return testPrisma.$transaction((tx) => claimBatch(tx, ALL_ROWS));
}
