// ---- database client ----
export {
  DATABASE_STATEMENT_TIMEOUT_MS,
  DATABASE_TRANSACTION_TIMEOUT_MS,
  createPrismaClient,
} from './platform/db/create-prisma-client/index.ts';
export { DATABASE_PING_TIMEOUT_MS, pingDatabase } from './platform/db/ping-database/index.ts';
export { OrderStatus, Prisma, PrismaClient } from '../generated/prisma/client.ts';

// ---- logger ----
export { createLogger } from './platform/logger/create-logger/index.ts';
export { LOG_LEVELS } from './platform/logger/log-levels/index.ts';
export { REQUEST_ID_LOG_KEY, currentLogContext, runWithLogContext } from './platform/logger/log-context/index.ts';
export { startTimer } from './platform/logger/duration/index.ts';
export { SLOW_REDIS_COMMAND_MESSAGE, observeSlowRedisCommands } from './platform/cache/slow-commands/index.ts';
export { SLOW_QUERY_MESSAGE } from './platform/db/slow-query/index.ts';
export type { LogContext, LogDeps, LogLevel } from './platform/logger/types.ts';
export type { Logger } from 'pino';

// ---- cache ----
export { RedisUrl } from './platform/cache/redis-url/index.ts';
export { REDIS_COMMAND_TIMEOUT_MS, createRedisClient } from './platform/cache/redis-client/index.ts';
export { NON_ERROR_NAME } from './platform/cache/loggable-error/index.ts';
export { CACHE_PING_TIMEOUT_MS, pingCache } from './platform/cache/ping-cache/index.ts';
export type { CacheDeps, CacheLog, RedisClient } from './platform/cache/types.ts';
export { readThrough } from './modules/catalog/cache/read-through/index.ts';
export { invalidate } from './modules/catalog/cache/invalidate/index.ts';
export {
  CATALOG_TTL_SECONDS,
  cachedProduct,
  cachedProductList,
  invalidateProduct,
  invalidateProductOrThrow,
  invalidateProductList,
  invalidateProductListOrThrow,
} from './modules/catalog/cache/catalog/index.ts';
export { CATALOG_GENERATION_KEY, productKey, productListKey } from './modules/catalog/cache/catalog-keys/index.ts';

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
} from './shared/errors/domain-errors/index.ts';
export { isForeignKeyViolation } from './platform/db/db-errors/index.ts';
export { appendOutboxEvent } from './modules/outbox/index.ts';
export type {
  CreateOrderInput,
  CreateOrderResult,
  GetOrderInput,
  GetOrderByIdInput,
  GetOrderStatusHistoryByIdInput,
  GetOrderStatusHistoryInput,
  ListUserOrdersInput,
  ListOrdersByStatusInput,
  ChangeOrderStatusInput,
  StatusHistoryEntry,
  Order,
  OrderItem,
  OrderItemRequest,
} from './modules/orders/index.ts';
export type {
  RegisterUserInput,
  RegisteredUserSession,
  VerifyCredentialsInput,
  IssueRefreshTokenInput,
  IssuedRefreshToken,
  RotateRefreshTokenInput,
  RotatedRefreshToken,
  RevokeRefreshTokenInput,
  User,
} from './modules/auth/index.ts';
export type {
  GetProductInput,
  CreateProductInput,
  CreateProductResult,
  UpdateProductPriceInput,
  Product,
} from './modules/catalog/index.ts';
export type { EventPayload } from './modules/outbox/index.ts';
export type { CreatePrismaClientOptions, Deps, Tx } from './platform/db/types.ts';
export type { Page, CursorPosition } from './shared/pagination/types.ts';
export type { DomainErrorCode, NotFoundEntity } from './shared/errors/types.ts';
export { listProducts, getProduct, createProduct, updateProductPrice } from './modules/catalog/index.ts';
export {
  registerUser,
  registerUserWithSession,
  verifyCredentials,
  REFRESH_TOKEN_TTL_MS,
  issueRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
  userExists,
} from './modules/auth/index.ts';
export { encodeCursor, decodeCursor } from './shared/pagination/cursor/index.ts';
export { HOURS_PER_DAY, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from './shared/time/index.ts';
export {
  getOrderTotalMinor,
  computeOrderRequestHash,
  createOrder,
  getOrder,
  getOrderById,
  getOrderStatusHistoryById,
  getOrderStatusHistory,
  listUserOrders,
  listOrdersByStatus,
  ALLOWED_TRANSITIONS,
  changeOrderStatus,
} from './modules/orders/index.ts';
