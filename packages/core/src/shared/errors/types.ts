import type { OrderStatus } from '@orders/contracts';
import type { DOMAIN_ERROR_CODE } from './domain-error-code/index.ts';

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODE)[keyof typeof DOMAIN_ERROR_CODE];

export type NotFoundEntity = 'user' | 'product' | 'order';

/** A move between two order statuses. A type alias, not an interface, so it fits DomainError's `details` record. */
export type StatusTransition = {
  readonly from: OrderStatus;
  readonly to: OrderStatus;
};
