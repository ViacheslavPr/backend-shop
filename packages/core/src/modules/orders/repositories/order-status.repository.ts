import type { OrderStatus } from '@orders/contracts';
import type { StatusHistoryEntry } from '../entities/order-status.entity.ts';
import type { Tx } from '../../../platform/db/types.ts';

/** The order_status_history table. Every method runs on the client it is given: `deps.prisma` or the service's `tx`. */
export const orderStatusRepository = {
  /** Entries of one order sorted by (changed_at, id). */
  async findHistory(db: Tx, orderId: number): Promise<readonly StatusHistoryEntry[]> {
    return db.orderStatusHistory.findMany({
      where: { orderId },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
      select: { fromStatus: true, toStatus: true, changedAt: true },
    });
  },

  async append(
    tx: Tx,
    entry: { readonly orderId: number; readonly fromStatus: OrderStatus; readonly toStatus: OrderStatus },
  ): Promise<void> {
    await tx.orderStatusHistory.create({ data: { orderId: entry.orderId, fromStatus: entry.fromStatus, toStatus: entry.toStatus } });
  },
};
