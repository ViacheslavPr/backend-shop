import { NotFoundError } from '../../../../shared/errors/domain-errors.ts';
import { findStatusHistory } from '../../repositories/status-history-reader.ts';
import type { GetOrderStatusHistoryInput, StatusHistoryEntry } from '../../../types.ts';
import type { Deps } from '../../../../platform/db/types.ts';

/** Same ownership rule as getOrder; entries sorted by (changed_at, id). */
export async function getOrderStatusHistory(
  deps: Deps,
  input: GetOrderStatusHistoryInput,
): Promise<readonly StatusHistoryEntry[]> {
  const order = await deps.prisma.order.findFirst({ where: { id: input.orderId, userId: input.userId }, select: { id: true } });
  if (order === null) {
    throw new NotFoundError('order');
  }
  return findStatusHistory(deps.prisma, order.id);
}
