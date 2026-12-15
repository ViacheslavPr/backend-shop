import type { Prisma } from '../../../../generated/prisma/client.ts';
import type { SlowOperationLogging } from '../../logger/types.ts';

export const SLOW_QUERY_MESSAGE = 'slow query';

/**
 * Listener for Prisma's 'query' event: one warn line per statement that took longer than the threshold. Only the SQL
 * text (with $1… placeholders) is logged, never event.params: parameters carry emails, password hashes and tokens.
 * The event is emitted in the caller's async context, so the line carries its requestId through the logger mixin.
 * Prisma times the adapter call: outside a transaction that includes waiting for a free pool connection, so with the
 * pool exhausted even `SELECT 1` can be reported slow.
 * Prisma emits the event only for a statement that succeeded: a statement that failed or was cancelled (a statement
 * timeout, say) never logs 'slow query'; it shows only as the error line of the request, under the same requestId.
 */
export function slowQueryListener(slow: SlowOperationLogging): (event: Prisma.QueryEvent) => void {
  return (event) => {
    if (event.duration <= slow.thresholdMs) return;
    slow.log.warn({ durationMs: Math.round(event.duration), query: event.query }, SLOW_QUERY_MESSAGE);
  };
}
