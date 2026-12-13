import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Longest incoming x-request-id kept; a longer one is replaced with a fresh UUID. */
export const MAX_REQUEST_ID_LENGTH = 128;

export const VALID_REQUEST_ID = new RegExp(`^[A-Za-z0-9._-]{1,${String(MAX_REQUEST_ID_LENGTH)}}$`);

// Fastify's own requestIdHeader option takes the header unvalidated, so we read it here.
export function resolveRequestId(request: Pick<IncomingMessage, 'headers'>): string {
  const incoming = request.headers[REQUEST_ID_HEADER];
  const isValid = typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming);
  return isValid ? incoming : randomUUID();
}
