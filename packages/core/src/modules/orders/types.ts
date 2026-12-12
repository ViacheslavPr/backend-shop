import type { OrderStatus } from '@orders/contracts';
import type { SqlFragment } from '../../platform/db/types.ts';
import type { CursorPosition } from '../../shared/pagination/types.ts';
import type { Order, OrderItemRequest } from './entities/order.entity.ts';

export interface ChangeOrderStatusInput {
  readonly orderId: number;
  readonly toStatus: OrderStatus;
}

export interface CreateOrderInput {
  readonly userId: number;
  readonly idempotencyKey: string;
  readonly items: readonly OrderItemRequest[];
}

export interface CreateOrderResult {
  order: Order;
  replayed: boolean;
}

export interface GetOrderByIdInput {
  readonly orderId: number;
}

export interface GetOrderStatusHistoryByIdInput {
  readonly orderId: number;
}

export interface GetOrderStatusHistoryInput {
  readonly userId: number;
  readonly orderId: number;
}

export interface GetOrderInput {
  readonly userId: number;
  readonly orderId: number;
}

export interface ListOrdersByStatusInput {
  readonly status: OrderStatus;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

export interface ListUserOrdersInput {
  readonly userId: number;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

/** A row of the orders read query as the driver returns it; every column is narrowed before use. */
export interface RawOrderRow {
  readonly id: unknown;
  readonly user_id: unknown;
  readonly status: unknown;
  readonly created_at: unknown;
  readonly position_created_at: unknown;
  readonly total_minor: unknown;
}

/** An order without its items, plus created_at as the microsecond UTC string the cursor needs. */
export interface OrderHead extends Omit<Order, 'items'> {
  readonly positionCreatedAt: string;
}

export interface OrderPageQuery {
  /** SQL condition over the `orders o` alias. */
  readonly filter: SqlFragment;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

export interface OrderQuery {
  /** SQL condition over the `orders o` alias. */
  readonly filter: SqlFragment;
  readonly limit: number;
}

export interface PositionedOrder {
  readonly order: Order;
  readonly position: CursorPosition;
}

/** A createOrder request after merging: items unique and sorted by productId, hash computed over them. */
export interface CanonicalOrderRequest {
  readonly userId: number;
  readonly idempotencyKey: string;
  readonly items: readonly OrderItemRequest[];
  readonly requestHash: string;
}

/** Which orders a page lists: one user's orders, or every user's orders in one status. */
export type OrderListFilter = { readonly userId: number } | { readonly status: OrderStatus };

/** A keyset page request: `cursor` is the opaque position of the previous page's last order. */
export interface OrderPageRequest {
  readonly limit: number;
  readonly cursor?: string | undefined;
}

export interface CurrentOrderStatus {
  readonly userId: number;
  readonly status: OrderStatus;
}

/** One status change of one order: the optimistic UPDATE and the history row both take it. */
export interface OrderStatusChange {
  readonly orderId: number;
  readonly fromStatus: OrderStatus;
  readonly toStatus: OrderStatus;
}
