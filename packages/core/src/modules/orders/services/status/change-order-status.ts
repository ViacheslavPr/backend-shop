import type { OrderStatus } from '@orders/contracts';
import { ConcurrentModificationError, NotFoundError } from '../../../../shared/errors/domain-errors.ts';
import { appendOutboxEvent } from '../../../outbox/repositories/append-outbox-event.ts';
import { getExistingOrder } from '../../repositories/order-reader.ts';
import { assertTransitionAllowed } from '../../entities/status-transitions.ts';
import type { ChangeOrderStatusInput, CurrentOrderStatus, Order } from '../../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';

/**
 * Moves an order along ALLOWED_TRANSITIONS: status (and updated_at), history from → to and outbox
 * order.status_changed in one transaction. Missing (also deleted concurrently) → NotFoundError('order');
 * forbidden → InvalidStatusTransitionError;
 * the status changed after it was read → ConcurrentModificationError.
 */
export async function changeOrderStatus(deps: Deps, input: ChangeOrderStatusInput): Promise<Order> {
  return deps.prisma.$transaction(async (tx) => changeStatusInTx(tx, input));
}

async function changeStatusInTx(tx: Tx, input: ChangeOrderStatusInput): Promise<Order> {
  const { orderId, toStatus } = input;
  const current = await readCurrentStatus(tx, orderId);
  assertTransitionAllowed(current.status, toStatus);
  await updateStatusIfUnchanged(tx, input, current.status);
  await tx.orderStatusHistory.create({ data: { orderId, fromStatus: current.status, toStatus } });
  await appendOutboxEvent(tx, 'order.status_changed', {
    orderId,
    userId: current.userId,
    fromStatus: current.status,
    toStatus,
  });
  return getExistingOrder(tx, orderId);
}

// A plain (non-locking) read: a forbidden transition is rejected without waiting on a row lock held by a writer.
async function readCurrentStatus(tx: Tx, orderId: number): Promise<CurrentOrderStatus> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { userId: true, status: true } });
  if (order === null) {
    throw new NotFoundError('order');
  }
  return order;
}

// Optimistic check: the UPDATE matches only while the status is still the one read, so of two concurrent
// identical changes exactly one applies. updateMany also sets @updatedAt.
async function updateStatusIfUnchanged(tx: Tx, input: ChangeOrderStatusInput, fromStatus: OrderStatus): Promise<void> {
  const { count } = await tx.order.updateMany({
    where: { id: input.orderId, status: fromStatus },
    data: { status: input.toStatus },
  });
  if (count === 0) {
    throw await explainLostUpdate(tx, input.orderId);
  }
}

// 0 rows: the order was either deleted or its status changed since the read; a re-read tells which.
async function explainLostUpdate(tx: Tx, orderId: number): Promise<Error> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true } });
  return order === null ? new NotFoundError('order') : new ConcurrentModificationError();
}
