import { EVENT_VERSION, EventEnvelope } from '@orders/contracts';
import type { OutboxRow } from '../../types.ts';

export class InvalidEventError extends Error {
  override name = 'InvalidEventError';
}

function formatIssues(issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[]): string {
  return issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`).join('; ');
}

/** Error messages carry zod paths and messages only, never payload values. requestId is left out when the row has none. */
export function decodeEvent(row: OutboxRow): EventEnvelope {
  const parsed = EventEnvelope.safeParse({
    id: row.id,
    type: row.type,
    version: row.version,
    occurredAt: row.occurredAt.toISOString(),
    payload: row.payload,
    ...(row.requestId === null ? {} : { requestId: row.requestId }),
  });
  if (!parsed.success) {
    throw new InvalidEventError(`invalid event envelope: ${formatIssues(parsed.error.issues)}`);
  }
  if (parsed.data.version !== EVENT_VERSION) {
    throw new InvalidEventError(`unsupported event version ${parsed.data.version} for ${parsed.data.type}`);
  }
  return parsed.data;
}
