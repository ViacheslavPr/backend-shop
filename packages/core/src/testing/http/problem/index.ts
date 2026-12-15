import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { z } from 'zod';
import { ProblemDetails } from '@orders/contracts';
import type { ExpectedUnauthorized } from '../../types.ts';

/** The content type of every problem response (a charset parameter may follow). */
export const PROBLEM_JSON = /^application\/problem\+json/;
export const JSON_CONTENT = /^application\/json/;

/** A version-4 UUID as randomUUID() and gen_random_uuid() write it: lower case. */
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function bodyOf(response: LightMyRequestResponse): unknown {
  return response.json();
}

/** Asserts a problem+json response with the given status and code and returns the parsed problem. */
export function expectProblem(response: LightMyRequestResponse, status: number, code: string): ProblemDetails {
  expect(response.statusCode).toBe(status);
  expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
  const problem = ProblemDetails.parse(response.json());
  expect(problem.code).toBe(code);
  return problem;
}

/** `details` of a 400 VALIDATION_FAILED problem: one issue per invalid field, each with its path. */
export const ProblemIssues = z.object({
  issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])) })),
});

/** The paths of the validation issues in a problem's details. */
export function issuePathsOf(problem: ProblemDetails): (string | number)[][] {
  return ProblemIssues.parse(problem.details).issues.map((issue) => issue.path);
}

/** The paths of the validation issues in a problem response. */
export function issuePaths(response: LightMyRequestResponse): (string | number)[][] {
  return issuePathsOf(ProblemDetails.parse(bodyOf(response)));
}

/** The body every auth-hook 401 carries, before `instance` and `requestId` (spec copy, RFC 9457 + the API spec). */
export const UNAUTHORIZED_PROBLEM = {
  type: 'about:blank',
  title: 'Unauthorized',
  status: 401,
  code: 'UNAUTHORIZED',
  detail: 'Authentication required',
} as const;

/** The path a problem names as `instance`: the request URL without its query. */
function pathOf(url: string): string {
  return url.split('?')[0] ?? url;
}

/** Asserts an auth-hook 401 in full: status, challenge, problem+json, and the whole body with the echoed request id. */
export function expectUnauthorizedProblem(response: LightMyRequestResponse, expected: ExpectedUnauthorized): void {
  expect(response.statusCode).toBe(UNAUTHORIZED_PROBLEM.status);
  expect(response.headers['www-authenticate']).toBe(expected.challenge);
  expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
  expect(response.json()).toEqual({
    ...UNAUTHORIZED_PROBLEM,
    instance: pathOf(expected.url),
    requestId: response.headers['x-request-id'],
  });
}
