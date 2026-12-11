import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { ProblemDetails } from '@orders/contracts';

const PROBLEM_JSON = /^application\/problem\+json/;

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
