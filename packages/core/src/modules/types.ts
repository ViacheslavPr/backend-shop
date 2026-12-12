import type { eventPayloadSchemas, EventType, OrderStatus } from '@orders/contracts';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts';

/** Effects injected into every scenario; business-logic never creates its own connection. */
export interface Deps {
  readonly prisma: PrismaClient;
}

export type Tx = Prisma.TransactionClient;

export interface Product {
  readonly id: number;
  readonly name: string;
  readonly priceMinor: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** A registered user as scenarios return it; the password hash never leaves business-logic. */
export interface User {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
}

export interface OrderItem {
  readonly productId: number;
  readonly quantity: number;
  readonly unitPriceMinor: number;
}

/** An order as scenarios return it: items sorted by productId, totalMinor summed in SQL and checked as a safe integer. */
export interface Order {
  readonly id: number;
  readonly userId: number;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly items: readonly OrderItem[];
  readonly totalMinor: number;
}

export interface StatusHistoryEntry {
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}

/** One keyset page; `nextCursor` is null on the last page. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface IssueRefreshTokenInput {
  readonly userId: number;
  readonly now: Date;
}

export interface IssuedRefreshToken {
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

export interface StoredRefreshToken {
  readonly id: string;
  readonly userId: number;
  readonly familyId: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedById: string | null;
}

export interface NewRefreshToken {
  readonly userId: number;
  readonly familyId: string;
  readonly expiresAt: Date;
}

export interface FamilyRevocation {
  readonly familyId: string;
  readonly now: Date;
}

export interface RegisterUserInput {
  /** Already normalized by the RegisterRequest contract; uniqueness is enforced on this value. */
  readonly email: string;
  readonly name: string;
  readonly password: string;
}

export interface RevokeRefreshTokenInput {
  readonly refreshToken: string;
  readonly now: Date;
}

export interface RotateRefreshTokenInput {
  readonly refreshToken: string;
  readonly now: Date;
}

export interface RotatedRefreshToken {
  readonly userId: number;
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

export interface VerifyCredentialsInput {
  readonly email: string;
  readonly password: string;
}

export interface CreateProductInput {
  readonly name: string;
  readonly priceMinor: number;
}

export interface GetProductInput {
  readonly productId: number;
}

export interface UpdateProductPriceInput {
  readonly productId: number;
  readonly priceMinor: number;
}

export type DomainErrorCode =
  | 'NOT_FOUND'
  | 'UNKNOWN_PRODUCTS'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INVALID_STATUS_TRANSITION'
  | 'CONCURRENT_MODIFICATION'
  | 'EMAIL_TAKEN'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_REFRESH_TOKEN'
  | 'REFRESH_TOKEN_REUSED'
  | 'INVALID_CURSOR';

export type NotFoundEntity = 'user' | 'product' | 'order';

export interface ChangeOrderStatusInput {
  readonly orderId: number;
  readonly toStatus: OrderStatus;
}

export interface CurrentOrderStatus {
  readonly userId: number;
  readonly status: OrderStatus;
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

/** Keyset position of an order: created_at in UTC with microseconds (as PostgreSQL stores it) and the order id. */
export interface CursorPosition {
  readonly createdAt: string;
  readonly id: number;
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

export interface OrderItemRequest {
  readonly productId: number;
  readonly quantity: number;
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
  readonly filter: Prisma.Sql;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

export interface OrderQuery {
  /** SQL condition over the `orders o` alias. */
  readonly filter: Prisma.Sql;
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

export type EventPayload<T extends EventType> = ReturnType<(typeof eventPayloadSchemas)[T]['parse']>;
