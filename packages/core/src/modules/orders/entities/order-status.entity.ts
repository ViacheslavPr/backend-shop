import type { OrderStatus } from '@orders/contracts';
import { InvalidStatusTransitionError } from '../../../shared/errors/domain-errors.ts';

/** The order lifecycle as data: each status maps to the statuses it may move to; SHIPPED is final. */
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

export interface CurrentOrderStatus {
  readonly userId: number;
  readonly status: OrderStatus;
}
