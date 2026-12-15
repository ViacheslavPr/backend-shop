import { STATUS_CODES } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ProblemDetails } from '@orders/contracts';
import type { ProblemSpec, SerializedProblem } from '../../types.ts';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
export const PROBLEM_TYPE = 'about:blank';
const UNKNOWN_STATUS_TITLE = 'Unknown Status';

export function problemTitle(status: number): string {
  return STATUS_CODES[status] ?? UNKNOWN_STATUS_TITLE;
}

function pathOf(url: string): string {
  const queryStart = url.indexOf('?');
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

export function buildProblem(spec: ProblemSpec, request: FastifyRequest): ProblemDetails {
  return {
    type: PROBLEM_TYPE,
    title: problemTitle(spec.status),
    status: spec.status,
    code: spec.code,
    detail: spec.detail,
    instance: pathOf(request.url),
    requestId: request.id,
    details: spec.details,
  };
}

export function sendProblem(reply: FastifyReply, problem: SerializedProblem): void {
  void reply
    .code(problem.status)
    .headers(problem.headers ?? {})
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem.body);
}
