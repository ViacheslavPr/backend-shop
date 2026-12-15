import { EVENT_TYPE } from '@orders/contracts';
import type { OrderStatus } from '@orders/contracts';
import { ConcurrentModificationError, NotFoundError } from '../../../../shared/errors/domain-errors/index.ts';
import { outboxRepository } from '../../../outbox/index.ts';
import { assertTransitionAllowed } from '../../entities/order-status/index.ts';
import { orderStatusRepository } from '../../repositories/order-status/index.ts';
import { orderReadRepository } from '../../repositories/order-read/index.ts';
import { orderRepository } from '../../repositories/order/index.ts';
import type { StatusHistoryEntry } from '../../entities/order-status/index.ts';
import type {
  ChangeOrderStatusInput,
  CurrentOrderStatus,
  GetOrderStatusHistoryByIdInput,
  GetOrderStatusHistoryInput,
} from '../../types.ts';
import type { Order } from '../../entities/order/index.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';
import { timedOperation } from '../../../../platform/logger/timed-operation/index.ts';
import type { LogDeps } from '../../../../platform/logger/types.ts';

/**
 * Moves an order along ALLOWED_TRANSITIONS: status (and updated_at), history from → to and outbox
 * order.status_changed in one transaction. Missing (also deleted concurrently) → NotFoundError('order');
 * forbidden → InvalidStatusTransitionError;
 * the status changed after it was read → ConcurrentModificationError.
 */
export async function changeOrderStatus(deps: Deps & LogDeps, input: ChangeOrderStatusInput): Promise<Order> {
  const fields = { operation: 'order.status_change', orderId: input.orderId, toStatus: input.toStatus };
  return timedOperation(deps.logger, fields, async () =>
    deps.prisma.$transaction(async (tx) => changeStatusInTx(tx, input)),
  );
}

async function changeStatusInTx(tx: Tx, input: ChangeOrderStatusInput): Promise<Order> {
  const { orderId, toStatus } = input;
  const current = await readCurrentStatus(tx, orderId);
  assertTransitionAllowed(current.status, toStatus);
  await updateStatusIfUnchanged(tx, input, current.status);
  await orderStatusRepository.append(tx, { orderId, fromStatus: current.status, toStatus });
  await outboxRepository.append(tx, EVENT_TYPE.orderStatusChanged, {
    orderId,
    userId: current.userId,
    fromStatus: current.status,
    toStatus,
  });
  return orderReadRepository.getExisting(tx, orderId);
}

async function readCurrentStatus(tx: Tx, orderId: number): Promise<CurrentOrderStatus> {
  const order = await orderRepository.findCurrentStatus(tx, orderId);
  if (order === null) {
    throw new NotFoundError('order');
  }
  return order;
}

async function updateStatusIfUnchanged(tx: Tx, input: ChangeOrderStatusInput, fromStatus: OrderStatus): Promise<void> {
  const count = await orderRepository.updateStatusIfUnchanged(tx, {
    orderId: input.orderId,
    fromStatus,
    toStatus: input.toStatus,
  });
  if (count === 0) {
    throw await explainLostUpdate(tx, input.orderId);
  }
}

// 0 rows: the order was either deleted or its status changed since the read; a re-read tells which.
async function explainLostUpdate(tx: Tx, orderId: number): Promise<Error> {
  return (await orderRepository.exists(tx, orderId)) ? new ConcurrentModificationError() : new NotFoundError('order');
}

/** Same ownership rule as getOrder; entries sorted by (changed_at, id). */
export async function getOrderStatusHistory(
  deps: Deps,
  input: GetOrderStatusHistoryInput,
): Promise<readonly StatusHistoryEntry[]> {
  if (!(await orderRepository.existsForUser(deps.prisma, input.orderId, input.userId))) {
    throw new NotFoundError('order');
  }
  return orderStatusRepository.findHistory(deps.prisma, input.orderId);
}

/** Back-office read: the history of any user's order. */
export async function getOrderStatusHistoryById(
  deps: Deps,
  input: GetOrderStatusHistoryByIdInput,
): Promise<readonly StatusHistoryEntry[]> {
  if (!(await orderRepository.exists(deps.prisma, input.orderId))) {
    throw new NotFoundError('order');
  }
  return orderStatusRepository.findHistory(deps.prisma, input.orderId);
}
