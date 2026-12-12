// ---- database client, seed ----
export { createPrismaClient } from './platform/db/create-prisma-client/index.ts';
export { DATABASE_PING_TIMEOUT_MS, pingDatabase } from './platform/db/ping-database/index.ts';
export { seed } from '../prisma/seed.ts';
export type { SeedResult } from '../prisma/types.ts';
export { OrderStatus, Prisma, PrismaClient } from '../generated/prisma/client.ts';

// ---- logger ----
export { createLogger, LOG_LEVELS } from './platform/logger/create-logger/index.ts';
export type { LogLevel } from './platform/logger/types.ts';
export type { Logger } from 'pino';

// ---- cache ----
export { RedisUrl } from './platform/cache/redis-url/index.ts';
export { REDIS_COMMAND_TIMEOUT_MS, createRedisClient } from './platform/cache/redis-client/index.ts';
export { NON_ERROR_NAME } from './platform/cache/loggable-error/index.ts';
export { CACHE_PING_TIMEOUT_MS, pingCache } from './platform/cache/ping-cache/index.ts';
export type {
  CacheDeps,
  CacheLog,
} from './platform/cache/types.ts';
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
export { CACHE_UNAVAILABLE_MESSAGE } from './modules/catalog/cache/cache-unavailable/index.ts';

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
  UpdateProductPriceInput,
  Product,
} from './modules/catalog/index.ts';
export type { EventPayload } from './modules/outbox/index.ts';
export type {
  Deps,
  Tx,
} from './platform/db/types.ts';
export type {
  Page,
  CursorPosition,
} from './shared/pagination/types.ts';
export type {
  DomainErrorCode,
  NotFoundEntity,
} from './shared/errors/types.ts';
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
