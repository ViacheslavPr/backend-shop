import type { StatusHistoryEntry } from '../../types.ts';
import type { Tx } from '../../../platform/db/types.ts';


/** Entries of one order sorted by (changed_at, id). */
export async function findStatusHistory(db: Tx, orderId: number): Promise<readonly StatusHistoryEntry[]> {
  return db.orderStatusHistory.findMany({
    where: { orderId },
    orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
    select: { fromStatus: true, toStatus: true, changedAt: true },
  });
}
