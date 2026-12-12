import { STATUS_CODES } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ProblemDetails } from '@orders/contracts';
import type { ProblemSpec, SerializedProblem } from '../../types.ts';

const PROBLEM_CONTENT_TYPE = 'application/problem+json';
const PROBLEM_TYPE = 'about:blank';
const UNKNOWN_STATUS_TITLE = 'Unknown Status';

function pathOf(url: string): string {
  const queryStart = url.indexOf('?');
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

export function buildProblem(spec: ProblemSpec, request: FastifyRequest): ProblemDetails {
  return {
    type: PROBLEM_TYPE,
    // Every status we emit has a Node phrase; the fallback only satisfies the index type.
    title: STATUS_CODES[spec.status] ?? UNKNOWN_STATUS_TITLE,
    status: spec.status,
    code: spec.code,
    detail: spec.detail,
    instance: pathOf(request.url),
    requestId: request.id,
    details: spec.details,
  };
}

export function sendProblem(reply: FastifyReply, problem: SerializedProblem): void {
  void reply.code(problem.status).headers(problem.headers ?? {}).type(PROBLEM_CONTENT_TYPE).send(problem.body);
}
