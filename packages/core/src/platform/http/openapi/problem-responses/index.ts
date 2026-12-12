import { ProblemDetails } from '@orders/contracts';
import type { ResponseExample, ResponseSpec } from '../../types.ts';
import { PROBLEM_CONTENT_TYPE, PROBLEM_TYPE, problemTitle } from '../../errors/problem/index.ts';

const MIN_PROBLEM_STATUS = 400;
const MAX_PROBLEM_STATUS = 599;
const EXAMPLE_REQUEST_ID = '00000000-0000-4000-8000-000000000000';

function assertProblemCodes(status: number, codes: readonly string[]): void {
  if (!Number.isInteger(status) || status < MIN_PROBLEM_STATUS || status > MAX_PROBLEM_STATUS) {
    throw new Error(`Problem status ${String(status)} is outside ${String(MIN_PROBLEM_STATUS)}-${String(MAX_PROBLEM_STATUS)}`);
  }
  if (codes.length === 0) {
    throw new Error(`Problem status ${String(status)} has no error codes`);
  }
  const duplicate = codes.find((code, index) => codes.indexOf(code) !== index);
  if (duplicate !== undefined) {
    throw new Error(`Problem status ${String(status)} lists code "${duplicate}" twice`);
  }
}

function problemExample(status: number, code: string): ResponseExample {
  const value = { type: PROBLEM_TYPE, title: problemTitle(status), status, code, requestId: EXAMPLE_REQUEST_ID } satisfies ProblemDetails;
  return { value };
}

function problemResponse(status: number, codes: readonly string[]): ResponseSpec {
  assertProblemCodes(status, codes);
  return {
    description: `${problemTitle(status)}: ${codes.join(', ')}`,
    contentType: PROBLEM_CONTENT_TYPE,
    schema: ProblemDetails,
    examples: Object.fromEntries(codes.map((code) => [code, problemExample(status, code)])),
  };
}

/** Standard problem+json responses: one per status, naming its error codes, with one example per code. */
export function problemResponses(codesByStatus: Readonly<Record<number, readonly string[]>>): Record<number, ResponseSpec> {
  return Object.fromEntries(Object.entries(codesByStatus).map(([status, codes]) => [status, problemResponse(Number(status), codes)]));
}
