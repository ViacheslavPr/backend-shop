import { testPrisma } from '@orders/core/testing';
import { claimBatch } from '../../outbox/store/claim-batch/index.ts';
import type { EventType } from '@orders/contracts';
import type { OutboxRow } from '../../types.ts';

const ALL_ROWS = { batchSize: 1000, maxAttempts: 5 };

// Reads the outbox the way the worker does: through claimBatch, in (occurred_at, id) order.
export async function claimAll(): Promise<OutboxRow[]> {
  return testPrisma.$transaction((tx) => claimBatch(tx, ALL_ROWS));
}

// The one claimed row of `type`; a business operation may write other event types next to it (createProduct
// writes product.created before any order exists).
export async function claimOfType(type: EventType): Promise<OutboxRow> {
  const rows = (await claimAll()).filter((row) => row.type === type);
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    throw new Error(`expected exactly one claimed ${type} row, got ${String(rows.length)}`);
  }
  return row;
}
