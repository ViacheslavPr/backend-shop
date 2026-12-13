import { z } from 'zod';
import { IDEMPOTENCY_KEY_PATTERN, IdempotencyKey, MAX_IDEMPOTENCY_KEY_LENGTH } from '../pagination/index.ts';

/** The request header that carries the private API's service key (lower case: node lower-cases incoming header names). */
export const API_KEY_HEADER = 'x-api-key';

// The non-empty pre-check stops the pipe early: IdempotencyKey alone reports two issues for ''.
const NonEmptyString = z.string().min(1);

/**
 * The `Idempotency-Key` request header of a create request: POST /orders requires it; private-api's POST /products
 * takes it as `.partial()`, optional. The input JSON schema of the pipe is its first stage only, so the length and the
 * pattern of IdempotencyKey are restated in `.meta` for the OpenAPI documents.
 */
export const IdempotencyKeyHeader = z.object({
  'idempotency-key': NonEmptyString.pipe(IdempotencyKey).meta({
    description: `Client-chosen key that makes a create request safe to retry: 1-${String(MAX_IDEMPOTENCY_KEY_LENGTH)} printable ASCII characters, no spaces. A retry with the same key and body answers 200 with what the first request created; the same key with another body answers 409 IDEMPOTENCY_CONFLICT.`,
    maxLength: MAX_IDEMPOTENCY_KEY_LENGTH,
    pattern: IDEMPOTENCY_KEY_PATTERN.source,
    examples: ['3f2b8c1e-0d4a-4c8e-9b1a-5e6f7a8b9c0d'],
  }),
});
