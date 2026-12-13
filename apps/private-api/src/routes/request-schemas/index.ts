import { IdempotencyKey, OrderStatus } from '@orders/contracts';
import { StrictPageQuery } from '@orders/core/http';
import { z } from 'zod';

export const StatusPageQuery = StrictPageQuery.extend({ status: OrderStatus });

// The non-empty pre-check stops the pipe early: contracts' IdempotencyKey alone reports two issues for ''.
const NonEmptyString = z.string().min(1);

/**
 * POST /products: Idempotency-Key is optional, so back-office clients that never sent it keep working unchanged.
 * When it is sent it follows the same rules as public-api's POST /orders.
 */
export const OptionalIdempotencyKeyHeader = z.object({ 'idempotency-key': NonEmptyString.pipe(IdempotencyKey).optional() });
