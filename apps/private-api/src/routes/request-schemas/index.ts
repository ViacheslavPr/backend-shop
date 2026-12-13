import { IdempotencyKeyHeader, OrderStatus } from '@orders/contracts';
import { StrictPageQuery } from '@orders/core/http';

export const StatusPageQuery = StrictPageQuery.extend({ status: OrderStatus });

/**
 * POST /products: Idempotency-Key is optional, so back-office clients that never sent it keep working unchanged.
 * When it is sent it follows the same rules as public-api's POST /orders: the one IdempotencyKeyHeader of contracts.
 */
export const OptionalIdempotencyKeyHeader = IdempotencyKeyHeader.partial();
