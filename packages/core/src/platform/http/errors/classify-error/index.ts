import { STATUS_CODES } from 'node:http';
import { isDatabaseUnavailable } from '../../../db/db-unavailable/index.ts';
import { DomainError } from '../../../../shared/errors/domain-errors/index.ts';
import { DOMAIN_ERROR_STATUS } from '../domain-error-status/index.ts';
import { VALIDATION_FAILED_DETAIL, RequestValidationError } from '../request-validation-error/index.ts';
import { UnauthorizedError } from '../unauthorized-error/index.ts';
import { RATE_LIMITED_DETAIL, RateLimitedError } from '../rate-limited-error/index.ts';
import {
  BAD_REQUEST,
  CLIENT_ERROR_MIN_STATUS,
  INTERNAL_SERVER_ERROR,
  SERVER_ERROR_MIN_STATUS,
  SERVICE_UNAVAILABLE,
  TOO_MANY_REQUESTS,
  UNAUTHORIZED,
} from '../../request/status/index.ts';
import type { Classifier, FastifyStatusError, ProblemSpec } from '../../types.ts';
import { PROBLEM_CODE, SERVICE_UNAVAILABLE_CODE } from '../problem-code/index.ts';

const UNAUTHORIZED_PROBLEM: ProblemSpec = {
  status: UNAUTHORIZED,
  code: PROBLEM_CODE.unauthorized,
  detail: 'Authentication required',
};
const WWW_AUTHENTICATE_HEADER = 'www-authenticate';
// No headers here: the limiter has set Retry-After and x-ratelimit-* on the reply before throwing.
const RATE_LIMITED_PROBLEM: ProblemSpec = {
  status: TOO_MANY_REQUESTS,
  code: PROBLEM_CODE.rateLimited,
  detail: RATE_LIMITED_DETAIL,
};

export const INTERNAL_PROBLEM: ProblemSpec = { status: INTERNAL_SERVER_ERROR, code: PROBLEM_CODE.internal };

/**
 * Retry-After of a 503 for an unavailable database. Short on purpose: a refused connection (closed port, Postgres
 * restarting) fails at once and is often gone a second later, while /ready (polled by the orchestrator) is what takes
 * an instance out of rotation. A 503 for a full pool comes only after the client has already waited
 * DATABASE_CONNECT_TIMEOUT_MS for a slot, so a second more does not turn the retry into a stampede.
 */
export const DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS = 1;
const RETRY_AFTER_HEADER = 'retry-after';

/** The detail of the 503 for an unavailable database (its code is SERVICE_UNAVAILABLE_CODE). */
export const DATABASE_UNAVAILABLE_DETAIL = 'Database unavailable';

const DATABASE_UNAVAILABLE_PROBLEM: ProblemSpec = {
  status: SERVICE_UNAVAILABLE,
  code: SERVICE_UNAVAILABLE_CODE,
  detail: DATABASE_UNAVAILABLE_DETAIL,
  headers: { [RETRY_AFTER_HEADER]: String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS) },
};

const FASTIFY_ERROR_CODE_PREFIX = 'FST_';

function classifyDomainError(error: unknown): ProblemSpec | undefined {
  if (!(error instanceof DomainError)) {
    return undefined;
  }
  const status = DOMAIN_ERROR_STATUS[error.code];
  return { status, code: error.code, detail: error.message, details: error.details };
}

function classifyValidationError(error: unknown): ProblemSpec | undefined {
  if (!(error instanceof RequestValidationError)) {
    return undefined;
  }
  return {
    status: BAD_REQUEST,
    code: PROBLEM_CODE.validationFailed,
    detail: VALIDATION_FAILED_DETAIL,
    details: { issues: error.issues },
  };
}

function classifyUnauthorizedError(error: unknown): ProblemSpec | undefined {
  if (!(error instanceof UnauthorizedError)) {
    return undefined;
  }
  const { challenge } = error;
  return challenge === undefined
    ? UNAUTHORIZED_PROBLEM
    : { ...UNAUTHORIZED_PROBLEM, headers: { [WWW_AUTHENTICATE_HEADER]: challenge } };
}

function classifyRateLimitedError(error: unknown): ProblemSpec | undefined {
  return error instanceof RateLimitedError ? RATE_LIMITED_PROBLEM : undefined;
}

function isFastifyStatusError(error: unknown): error is FastifyStatusError {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith(FASTIFY_ERROR_CODE_PREFIX) &&
    'statusCode' in error &&
    typeof error.statusCode === 'number'
  );
}

function isClientStatus(status: number): boolean {
  return status >= CLIENT_ERROR_MIN_STATUS && status < SERVER_ERROR_MIN_STATUS;
}

// "I'm a Teapot" -> IM_A_TEAPOT: apostrophes vanish, other non-alphanumeric runs become one '_'.
export function toProblemCode(phrase: string): string {
  return phrase
    .toUpperCase()
    .replaceAll("'", '')
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// Only Fastify's own 4xx errors are trusted: any other statusCode may come from an upstream call and leak its details.
function classifyFastifyClientError(error: unknown): ProblemSpec | undefined {
  const isClientError = isFastifyStatusError(error) && isClientStatus(error.statusCode);
  const phrase = isClientError ? STATUS_CODES[error.statusCode] : undefined;
  if (!isClientError || phrase === undefined) {
    return undefined;
  }
  return { status: error.statusCode, code: toProblemCode(phrase), detail: error.message };
}

// The driver message names the host and port: the client gets only the fixed detail, the log keeps the original.
function classifyDatabaseUnavailable(error: unknown): ProblemSpec | undefined {
  return isDatabaseUnavailable(error) ? DATABASE_UNAVAILABLE_PROBLEM : undefined;
}

const CLASSIFIERS: readonly Classifier[] = [
  classifyDomainError,
  classifyValidationError,
  classifyUnauthorizedError,
  classifyRateLimitedError,
  classifyFastifyClientError,
  classifyDatabaseUnavailable,
];

// Anything no classifier recognises is treated as a bug and hidden behind 500.
export function classifyError(error: unknown): ProblemSpec {
  const recognised = CLASSIFIERS.reduce<ProblemSpec | undefined>(
    (found, classify) => found ?? classify(error),
    undefined,
  );
  return recognised ?? INTERNAL_PROBLEM;
}
