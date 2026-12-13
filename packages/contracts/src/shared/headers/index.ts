import { z } from 'zod';
import { IdempotencyKey } from '../pagination/index.ts';

/** The request header that carries the private API's service key (lower case: node lower-cases incoming header names). */
export const API_KEY_HEADER = 'x-api-key';

/**
 * The `Idempotency-Key` request header of a create request (POST /orders requires it; private-api's POST /products
 * takes it as `.partial()`, optional). The non-empty pre-check stops the pipe early: IdempotencyKey alone reports two
 * issues for ''.
 */
export const IdempotencyKeyHeader = z.object({ 'idempotency-key': z.string().min(1).pipe(IdempotencyKey) });
