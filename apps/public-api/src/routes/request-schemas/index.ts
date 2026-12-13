import { IDEMPOTENCY_KEY_PATTERN, IdempotencyKey, MAX_IDEMPOTENCY_KEY_LENGTH } from '@orders/contracts';
import { z } from 'zod';

// The non-empty pre-check stops the pipe early: contracts' IdempotencyKey alone reports two issues for ''.
const NonEmptyString = z.string().min(1);

// The input JSON schema of the pipe is its first stage only, so the length and pattern of IdempotencyKey are restated.
export const IdempotencyKeyHeader = z.object({
  'idempotency-key': NonEmptyString.pipe(IdempotencyKey).meta({
    description: `Client-chosen key that makes POST /orders safe to retry: 1-${String(MAX_IDEMPOTENCY_KEY_LENGTH)} printable ASCII characters, no spaces. A retry with the same key and body answers 200 with the first order; the same key with another body answers 409 IDEMPOTENCY_CONFLICT.`,
    maxLength: MAX_IDEMPOTENCY_KEY_LENGTH,
    pattern: IDEMPOTENCY_KEY_PATTERN.source,
    examples: ['3f2b8c1e-0d4a-4c8e-9b1a-5e6f7a8b9c0d'],
  }),
});
