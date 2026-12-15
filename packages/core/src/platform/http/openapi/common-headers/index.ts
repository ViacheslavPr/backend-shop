import { z } from 'zod';
import type { OperationSpec, ResponseHeaderSpec, ResponseSpec } from '../../types.ts';
import { REQUEST_ID_HEADER, VALID_REQUEST_ID } from '../../app/request-id/index.ts';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '../../errors/classify-error/index.ts';

/** On every 503 for an unavailable database. */
export const RETRY_AFTER_RESPONSE_HEADER: Readonly<Record<string, ResponseHeaderSpec>> = {
  'Retry-After': {
    description: 'Seconds to wait before retrying; /ready tells when the instance is back.',
    required: true,
    schema: z.literal(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS)),
  },
};

/** On every response: the id the request ran under. */
export const REQUEST_ID_RESPONSE_HEADER: Readonly<Record<string, ResponseHeaderSpec>> = {
  [REQUEST_ID_HEADER]: {
    description: `The request id: the incoming ${REQUEST_ID_HEADER} when it matches ${VALID_REQUEST_ID.source}, else a generated UUID. Problem bodies repeat it as requestId.`,
    required: true,
    schema: z.string().regex(VALID_REQUEST_ID),
  },
};

const RequestIdHeaderValue = z
  .string()
  .optional()
  .meta({
    description: `Optional correlation id, echoed in the ${REQUEST_ID_HEADER} response header. A value that does not match ${VALID_REQUEST_ID.source} is replaced by a generated UUID, never refused.`,
  });

function withRequestIdResponse(response: ResponseSpec): ResponseSpec {
  return { ...response, headers: { ...response.headers, ...REQUEST_ID_RESPONSE_HEADER } };
}

// withRequestId owns x-request-id: one the operation declares itself would be silently replaced.
function assertNoRequestId(operation: OperationSpec): void {
  if (Object.keys(operation.headers?.shape ?? {}).some((name) => name.toLowerCase() === REQUEST_ID_HEADER)) {
    throw new Error(`${operation.operationId} already declares the ${REQUEST_ID_HEADER} header parameter`);
  }
  const status = Object.keys(operation.responses).find((key) =>
    Object.keys(operation.responses[Number(key)]?.headers ?? {}).some(
      (name) => name.toLowerCase() === REQUEST_ID_HEADER,
    ),
  );
  if (status !== undefined) {
    throw new Error(`${operation.operationId} already declares the ${REQUEST_ID_HEADER} header of response ${status}`);
  }
}

/**
 * The operation with x-request-id described on both sides: an optional header parameter after its own headers (whose
 * field instances stay the ones the handler parses with), and a header of every response.
 */
export function withRequestId(operation: OperationSpec): OperationSpec {
  assertNoRequestId(operation);
  return {
    ...operation,
    headers: z.object({ ...operation.headers?.shape, [REQUEST_ID_HEADER]: RequestIdHeaderValue }),
    responses: Object.fromEntries(
      Object.entries(operation.responses).map(([status, response]) => [status, withRequestIdResponse(response)]),
    ),
  };
}
