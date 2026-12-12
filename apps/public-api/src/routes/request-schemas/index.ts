import { IdempotencyKey } from '@orders/contracts';
import { z } from 'zod';

// The non-empty pre-check stops the pipe early: contracts' IdempotencyKey alone reports two issues for ''.
const NonEmptyString = z.string().min(1);

export const IdempotencyKeyHeader = z.object({ 'idempotency-key': NonEmptyString.pipe(IdempotencyKey) });
