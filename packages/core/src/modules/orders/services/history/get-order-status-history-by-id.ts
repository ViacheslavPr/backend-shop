import { NotFoundError } from '../../../../shared/errors/domain-errors.ts';
import { findStatusHistory } from '../../repositories/status-history-reader.ts';
import type { GetOrderStatusHistoryByIdInput, StatusHistoryEntry } from '../../../types.ts';
import type { Deps } from '../../../../platform/db/types.ts';

/** Back-office read: the history of any user's order. */
export async function getOrderStatusHistoryById(
  deps: Deps,
  input: GetOrderStatusHistoryByIdInput,
): Promise<readonly StatusHistoryEntry[]> {
  const order = await deps.prisma.order.findUnique({ where: { id: input.orderId }, select: { id: true } });
  if (order === null) {
    throw new NotFoundError('order');
  }
  return findStatusHistory(deps.prisma, order.id);
}
