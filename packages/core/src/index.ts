// ---- database client, seed ----
export { createPrismaClient } from './platform/db/create-prisma-client.ts';
export { getOrderTotalMinor } from './modules/orders/repositories/order-total.ts';
export { computeOrderRequestHash } from './modules/orders/entities/order-request-hash.ts';
export { seed } from '../prisma/seed.ts';
export type { SeedResult } from '../prisma/types.ts';
export { OrderStatus, Prisma, PrismaClient } from '../generated/prisma/client.ts';

// ---- logger ----
export { createLogger, LOG_LEVELS } from './platform/logger/create-logger.ts';
export type { LogLevel } from './platform/logger/types.ts';
export type { Logger } from 'pino';

// ---- cache ----
export { RedisUrl } from './platform/cache/redis-url.ts';
export { createRedisClient } from './platform/cache/redis-client.ts';
export type { CacheDeps, CacheLog } from './platform/cache/types.ts';
export { readThrough } from './modules/catalog/cache/read-through.cache.ts';
export { invalidate } from './modules/catalog/cache/invalidate.cache.ts';
export {
  CATALOG_TTL_SECONDS,
  cachedProduct,
  cachedProductList,
  invalidateProduct,
  invalidateProductOrThrow,
  invalidateProductList,
} from './modules/catalog/cache/catalog.cache.ts';
export { CATALOG_GENERATION_KEY, productKey, productListKey } from './modules/catalog/cache/catalog-keys.cache.ts';

// ---- domain: modules and shared ----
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
} from './shared/errors/domain-errors.ts';
export { isForeignKeyViolation } from './shared/errors/db-errors.ts';
export { appendOutboxEvent } from './modules/outbox/index.ts';
export type {
  Product,
  Order,
  OrderItem,
  StatusHistoryEntry,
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
} from './modules/types.ts';
export type { EventPayload } from './modules/outbox/index.ts';
export type { Deps, Tx } from './platform/db/types.ts';
export type { Page, CursorPosition } from './shared/pagination/types.ts';
export type { DomainErrorCode, NotFoundEntity } from './shared/errors/types.ts';
export { listProducts } from './modules/catalog/services/list-products.ts';
export { getProduct } from './modules/catalog/services/get-product.ts';
export { createProduct } from './modules/catalog/services/create-product.ts';
export { updateProductPrice } from './modules/catalog/services/update-product-price.ts';
export { registerUser } from './modules/auth/services/register-user.ts';
export { verifyCredentials } from './modules/auth/services/verify-credentials.ts';
export { REFRESH_TOKEN_TTL_MS, issueRefreshToken } from './modules/auth/services/issue-refresh-token.ts';
export { rotateRefreshToken } from './modules/auth/services/rotate-refresh-token.ts';
export { revokeRefreshToken } from './modules/auth/services/revoke-refresh-token.ts';
export { encodeCursor, decodeCursor } from './shared/pagination/cursor.ts';
export { createOrder } from './modules/orders/services/create/create-order.ts';
export { getOrder } from './modules/orders/services/read/get-order.ts';
export { getOrderById } from './modules/orders/services/read/get-order-by-id.ts';
export { getOrderStatusHistoryById } from './modules/orders/services/history/get-order-status-history-by-id.ts';
export { getOrderStatusHistory } from './modules/orders/services/history/get-order-status-history.ts';
export { listUserOrders } from './modules/orders/services/read/list-user-orders.ts';
export { listOrdersByStatus } from './modules/orders/services/read/list-orders-by-status.ts';
export { ALLOWED_TRANSITIONS } from './modules/orders/entities/status-transitions.ts';
export { changeOrderStatus } from './modules/orders/services/status/change-order-status.ts';
