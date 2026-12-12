import { STATUS_CODES } from 'node:http';
import { DomainError } from '../../../../shared/errors/domain-errors/index.ts';
import { DOMAIN_ERROR_STATUS } from '../domain-error-status/index.ts';
import { RequestValidationError } from '../request-validation-error/index.ts';
import { UnauthorizedError } from '../unauthorized-error/index.ts';
import {
  BAD_REQUEST,
  CLIENT_ERROR_MIN_STATUS,
  INTERNAL_SERVER_ERROR,
  SERVER_ERROR_MIN_STATUS,
  UNAUTHORIZED,
} from '../../request/status/index.ts';
import type { Classifier, FastifyStatusError, ProblemSpec } from '../../types.ts';

const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';
const VALIDATION_FAILED_DETAIL = 'Request validation failed';

const UNAUTHORIZED_PROBLEM: ProblemSpec = { status: UNAUTHORIZED, code: 'UNAUTHORIZED', detail: 'Authentication required' };
const WWW_AUTHENTICATE_HEADER = 'www-authenticate';

export const INTERNAL_PROBLEM: ProblemSpec = { status: INTERNAL_SERVER_ERROR, code: 'INTERNAL' };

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
    code: VALIDATION_FAILED_CODE,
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
function toProblemCode(phrase: string): string {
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

const CLASSIFIERS: readonly Classifier[] = [
  classifyDomainError,
  classifyValidationError,
  classifyUnauthorizedError,
  classifyFastifyClientError,
];

// Anything no classifier recognises is treated as a bug and hidden behind 500.
export function classifyError(error: unknown): ProblemSpec {
  const recognised = CLASSIFIERS.reduce<ProblemSpec | undefined>(
    (found, classify) => found ?? classify(error),
    undefined,
  );
  return recognised ?? INTERNAL_PROBLEM;
}
