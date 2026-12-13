import type { FastifyReply, FastifyRequest } from 'fastify';
import { isStatementTimeout } from '../../../db/db-unavailable/index.ts';
import { classifyError, INTERNAL_PROBLEM } from '../classify-error/index.ts';
import { buildProblem, sendProblem } from '../problem/index.ts';
import { NOT_FOUND, SERVER_ERROR_MIN_STATUS } from '../../request/status/index.ts';
import type { ProblemSpec, SerializedProblem } from '../../types.ts';

const ROUTE_NOT_FOUND: ProblemSpec = { status: NOT_FOUND, code: 'ROUTE_NOT_FOUND', detail: 'Route not found' };
const UNHANDLED_ERROR_MESSAGE = 'Unhandled error';
const BUILD_FAILURE_MESSAGE = 'Failed to build the problem response';
/**
 * `dbFailure` of the error line of a statement cancelled at statement_timeout: a query that is always slow (or a lock
 * held too long) then shows up as its own kind of 503, not lost among unreachable-database ones.
 */
export const DB_FAILURE_STATEMENT_TIMEOUT = 'statement_timeout';

function dbFailureField(error: unknown): { readonly dbFailure?: string } {
  return isStatementTimeout(error) ? { dbFailure: DB_FAILURE_STATEMENT_TIMEOUT } : {};
}

function logProblem(request: FastifyRequest, spec: ProblemSpec, error: unknown): void {
  if (spec.status >= SERVER_ERROR_MIN_STATUS) {
    request.log.error({ err: error, ...dbFailureField(error) }, UNHANDLED_ERROR_MESSAGE);
    return;
  }
  request.log.info({ code: spec.code, status: spec.status }, spec.detail ?? spec.code);
}

function serializeProblem(spec: ProblemSpec, request: FastifyRequest): SerializedProblem {
  return { status: spec.status, body: JSON.stringify(buildProblem(spec, request)), headers: spec.headers };
}

// Domain details are arbitrary data (getters, bigint), so classifying or serializing them may throw.
function serializeSafely(error: unknown, request: FastifyRequest): SerializedProblem {
  try {
    const spec = classifyError(error);
    const problem = serializeProblem(spec, request);
    logProblem(request, spec, error);
    return problem;
  } catch (buildFailure) {
    request.log.error({ err: error }, UNHANDLED_ERROR_MESSAGE);
    request.log.error({ err: buildFailure }, BUILD_FAILURE_MESSAGE);
    return serializeProblem(INTERNAL_PROBLEM, request);
  }
}

// Accepts unknown because route handlers may throw non-Error values.
export function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  sendProblem(reply, serializeSafely(error, request));
}

export function handleNotFound(request: FastifyRequest, reply: FastifyReply): void {
  logProblem(request, ROUTE_NOT_FOUND, undefined);
  sendProblem(reply, serializeProblem(ROUTE_NOT_FOUND, request));
}
