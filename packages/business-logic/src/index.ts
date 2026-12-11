export {
  DomainError,
  NotFoundError,
  UnknownProductsError,
  IdempotencyConflictError,
  InvalidStatusTransitionError,
  ConcurrentModificationError,
  EmailTakenError,
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  RefreshTokenReusedError,
  InvalidCursorError,
} from './shared/errors.ts';
export { isForeignKeyViolation } from './shared/db-errors.ts';
export { appendOutboxEvent } from './shared/outbox.ts';
export type {
  DomainErrorCode,
  NotFoundEntity,
  EventPayload,
  Deps,
  Tx,
  Product,
  Order,
  OrderItem,
  StatusHistoryEntry,
  Page,
  User,
  GetProductInput,
  CreateProductInput,
  UpdateProductPriceInput,
  RegisterUserInput,
  VerifyCredentialsInput,
  IssueRefreshTokenInput,
  IssuedRefreshToken,
  RotateRefreshTokenInput,
  RotatedRefreshToken,
  RevokeRefreshTokenInput,
  CursorPosition,
  OrderItemRequest,
  CreateOrderInput,
  CreateOrderResult,
  GetOrderInput,
  GetOrderByIdInput,
  GetOrderStatusHistoryByIdInput,
  GetOrderStatusHistoryInput,
  ListUserOrdersInput,
  ListOrdersByStatusInput,
  ChangeOrderStatusInput,
} from './types.ts';
export { listProducts } from './catalog/list-products.ts';
export { getProduct } from './catalog/get-product.ts';
export { createProduct } from './catalog/create-product.ts';
export { updateProductPrice } from './catalog/update-product-price.ts';
export { registerUser } from './auth/credentials/register-user.ts';
export { verifyCredentials } from './auth/credentials/verify-credentials.ts';
export { REFRESH_TOKEN_TTL_MS, issueRefreshToken } from './auth/refresh-tokens/issue-refresh-token.ts';
export { rotateRefreshToken } from './auth/refresh-tokens/rotate-refresh-token.ts';
export { revokeRefreshToken } from './auth/refresh-tokens/revoke-refresh-token.ts';
export { encodeCursor, decodeCursor } from './orders/internal/cursor.ts';
export { createOrder } from './orders/create/create-order.ts';
export { getOrder } from './orders/read/get-order.ts';
export { getOrderById } from './orders/read/get-order-by-id.ts';
export { getOrderStatusHistoryById } from './orders/history/get-order-status-history-by-id.ts';
export { getOrderStatusHistory } from './orders/history/get-order-status-history.ts';
export { listUserOrders } from './orders/read/list-user-orders.ts';
export { listOrdersByStatus } from './orders/read/list-orders-by-status.ts';
export { ALLOWED_TRANSITIONS } from './orders/status/status-transitions.ts';
export { changeOrderStatus } from './orders/status/change-order-status.ts';
