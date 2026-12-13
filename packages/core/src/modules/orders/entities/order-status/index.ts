import { OrderStatus } from '@orders/contracts';
import { InvalidStatusTransitionError } from '../../../../shared/errors/domain-errors/index.ts';

/** The status a new order starts in (the first history entry is null → INITIAL_ORDER_STATUS). */
export const INITIAL_ORDER_STATUS = OrderStatus.enum.CREATED;

/**
 * The order lifecycle as data: each status maps to the statuses it may move to; SHIPPED is final.
 * Lives in the entity, not in `@orders/contracts`, because no client reads it; it moves to contracts only once one does.
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  CREATED: ['CONFIRMED'],
  CONFIRMED: ['SHIPPED'],
  SHIPPED: [],
};

export function assertTransitionAllowed(from: OrderStatus, to: OrderStatus): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new InvalidStatusTransitionError(from, to);
  }
}

export interface StatusHistoryEntry {
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}
