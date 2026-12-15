// Public API of the orders module; other modules import only this file.
import { orderRepository } from './repositories/order/index.ts';

export { createOrder, getOrder, getOrderById, listOrdersByStatus, listUserOrders } from './services/order/index.ts';
export { changeOrderStatus, getOrderStatusHistory, getOrderStatusHistoryById } from './services/order-status/index.ts';
export { ALLOWED_TRANSITIONS } from './entities/order-status/index.ts';
export { computeOrderRequestHash } from './entities/order-request-hash/index.ts';
/** Kept for the public `@orders/core` API; delegates to `orderRepository.getTotalMinor`. */
export const getOrderTotalMinor: typeof orderRepository.getTotalMinor = (db, orderId) =>
  orderRepository.getTotalMinor(db, orderId);
export type { StatusHistoryEntry } from './entities/order-status/index.ts';
export type { Order, OrderItem, OrderItemRequest } from './entities/order/index.ts';
export type {
  ChangeOrderStatusInput,
  CreateOrderInput,
  CreateOrderResult,
  GetOrderByIdInput,
  GetOrderInput,
  GetOrderStatusHistoryByIdInput,
  GetOrderStatusHistoryInput,
  ListOrdersByStatusInput,
  ListUserOrdersInput,
} from './types.ts';
