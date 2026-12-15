import { MAX_ERROR_STATUS, MIN_ERROR_STATUS, ProblemDetails } from '@orders/contracts';
import type {
  ProblemCode,
  ProblemCodesByStatus,
  ProblemHeadersByStatus,
  ResponseExample,
  ResponseHeaderSpec,
  ResponseSpec,
} from '../../types.ts';
import { PROBLEM_CONTENT_TYPE, PROBLEM_TYPE, problemTitle } from '../../errors/problem/index.ts';
import { PROBLEM_CODE } from '../../errors/problem-code/index.ts';
import {
  BAD_REQUEST,
  INTERNAL_SERVER_ERROR,
  PAYLOAD_TOO_LARGE,
  SERVICE_UNAVAILABLE,
  UNSUPPORTED_MEDIA_TYPE,
  URI_TOO_LONG,
} from '../../request/status/index.ts';
import { RETRY_AFTER_RESPONSE_HEADER } from '../common-headers/index.ts';

/** What a JSON request body fails with before the handler: schema or malformed JSON, too large, not JSON. */
export const JSON_BODY_PROBLEMS: ProblemCodesByStatus = {
  [BAD_REQUEST]: [PROBLEM_CODE.validationFailed, PROBLEM_CODE.badRequest],
  [PAYLOAD_TOO_LARGE]: [PROBLEM_CODE.payloadTooLarge],
  [UNSUPPORTED_MEDIA_TYPE]: [PROBLEM_CODE.unsupportedMediaType],
};

/**
 * What a path with parameters fails with: a schema violation, an undecodable URL, a parameter over Fastify's
 * maxParamLength. The last two are Fastify frameworkErrors, answered before any hook, so the OpenAPI guard of the
 * tests never sees them; problem-responses/tests/framework-errors pins them instead.
 */
export const PATH_PARAMETER_PROBLEMS: ProblemCodesByStatus = {
  [BAD_REQUEST]: [PROBLEM_CODE.validationFailed, PROBLEM_CODE.badRequest],
  [URI_TOO_LONG]: [PROBLEM_CODE.uriTooLong],
};

/** The codes of several sets joined per status, each code once, in first-seen order. */
export function combineProblemCodes(...sets: readonly ProblemCodesByStatus[]): ProblemCodesByStatus {
  const combined = new Map<number, readonly ProblemCode[]>();
  for (const [status, codes] of sets.flatMap((set) => Object.entries(set))) {
    const known = combined.get(Number(status)) ?? [];
    combined.set(Number(status), [...known, ...codes.filter((code) => !known.includes(code))]);
  }
  return Object.fromEntries(combined);
}

/** The requestId of every documented problem example: a fixed UUID v4, so the document is stable. */
export const EXAMPLE_REQUEST_ID = '00000000-0000-4000-8000-000000000000';

function assertProblemCodes(status: number, codes: readonly ProblemCode[]): void {
  if (!Number.isInteger(status) || status < MIN_ERROR_STATUS || status > MAX_ERROR_STATUS) {
    throw new Error(
      `Problem status ${String(status)} is outside ${String(MIN_ERROR_STATUS)}-${String(MAX_ERROR_STATUS)}`,
    );
  }
  if (codes.length === 0) {
    throw new Error(`Problem status ${String(status)} has no error codes`);
  }
  const duplicate = codes.find((code, index) => codes.indexOf(code) !== index);
  if (duplicate !== undefined) {
    throw new Error(`Problem status ${String(status)} lists code "${duplicate}" twice`);
  }
}

function problemExample(status: number, code: ProblemCode): ResponseExample {
  const value = {
    type: PROBLEM_TYPE,
    title: problemTitle(status),
    status,
    code,
    requestId: EXAMPLE_REQUEST_ID,
  } satisfies ProblemDetails;
  return { value };
}

function problemResponse(
  status: number,
  codes: readonly ProblemCode[],
  headers: Readonly<Record<string, ResponseHeaderSpec>> | undefined,
): ResponseSpec {
  assertProblemCodes(status, codes);
  return {
    description: `${problemTitle(status)}: ${codes.join(', ')}`,
    contentType: PROBLEM_CONTENT_TYPE,
    schema: ProblemDetails,
    ...(headers === undefined ? {} : { headers }),
    examples: Object.fromEntries(codes.map((code) => [code, problemExample(status, code)])),
  };
}

function assertHeadersHaveStatus(codesByStatus: ProblemCodesByStatus, headersByStatus: ProblemHeadersByStatus): void {
  const orphan = Object.keys(headersByStatus).find((status) => !(status in codesByStatus));
  if (orphan === undefined) {
    return;
  }
  throw new Error(`Problem headers given for status ${orphan}, which lists no codes`);
}

/** Standard problem+json responses: one per status, naming its error codes, with one example per code and its headers. */
export function problemResponses(
  codesByStatus: ProblemCodesByStatus,
  headersByStatus: ProblemHeadersByStatus = {},
): Record<number, ResponseSpec> {
  assertHeadersHaveStatus(codesByStatus, headersByStatus);
  return Object.fromEntries(
    Object.entries(codesByStatus).map(([status, codes]) => [
      status,
      problemResponse(Number(status), codes, headersByStatus[Number(status)]),
    ]),
  );
}

// 500 and 503 are serverProblemResponses' own: it sets their codes and the 503 header, and does not merge a caller's.
function assertNotServerStatus(what: string, byStatus: Readonly<Record<number, unknown>>): void {
  const taken = [INTERNAL_SERVER_ERROR, SERVICE_UNAVAILABLE].find((status) => status in byStatus);
  if (taken !== undefined) {
    throw new Error(`Problem ${what} given for status ${String(taken)}, which serverProblemResponses sets itself`);
  }
}

/**
 * problemResponses plus what any route that reaches the database may answer: 500 INTERNAL for a bug, and 503
 * SERVICE_UNAVAILABLE with Retry-After while the database is unreachable.
 */
export function serverProblemResponses(
  codesByStatus: ProblemCodesByStatus,
  headersByStatus: ProblemHeadersByStatus = {},
): Record<number, ResponseSpec> {
  assertNotServerStatus('codes', codesByStatus);
  assertNotServerStatus('headers', headersByStatus);
  return problemResponses(
    {
      ...codesByStatus,
      [INTERNAL_SERVER_ERROR]: [PROBLEM_CODE.internal],
      [SERVICE_UNAVAILABLE]: [PROBLEM_CODE.serviceUnavailable],
    },
    { ...headersByStatus, [SERVICE_UNAVAILABLE]: RETRY_AFTER_RESPONSE_HEADER },
  );
}
