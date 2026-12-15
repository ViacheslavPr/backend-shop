import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ConcurrentModificationError,
  DomainError,
  EmailTakenError,
  IdempotencyConflictError,
  InvalidCredentialsError,
  InvalidCursorError,
  InvalidRefreshTokenError,
  InvalidStatusTransitionError,
  NotFoundError,
  RefreshTokenReusedError,
  UnknownProductsError,
} from '@orders/core';
import { TOKEN_TYPE_BEARER, ProblemDetails } from '@orders/contracts';
import { UnauthorizedError, parseRequest } from '../../../../http.ts';
import { BODY_LIMIT_BYTES, LEVEL_ERROR, LEVEL_INFO, UUID_V4 } from '../../../../testing/http/index.ts';
import type { LogLine } from '../../../../testing/http/index.ts';
import { buildTestApp } from '../../../../testing/http/test-app/index.ts';
import { captureUnavailableDatabaseFailures } from '../../../../testing/db/db-failures/index.ts';
import { STARTING_UP, TOO_MANY_CLIENTS } from '../../../../testing/db/fake-postgres/index.ts';
import { TERMINATED_BY_ADMIN } from '../../../../testing/db/terminated-backend/index.ts';
import { DATABASE_UNAVAILABLE_DETAIL, DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '../classify-error/index.ts';
import { SERVICE_UNAVAILABLE_CODE } from '../problem-code/index.ts';
import { DB_FAILURE_STATEMENT_TIMEOUT } from './index.ts';
import { VALIDATION_FAILED_DETAIL } from '../request-validation-error/index.ts';
import { PROBLEM_JSON } from '../../../../testing/http/problem/index.ts';
import { JSON_CONTENT_TYPE } from '../../openapi/build-document/index.ts';
import { REQUEST_ID_LOG_KEY } from '../../../logger/log-context/index.ts';

interface DomainCase {
  readonly error: DomainError;
  readonly status: number;
  readonly title: string;
  readonly details: Record<string, unknown>;
}

const DOMAIN_CASES: readonly DomainCase[] = [
  { error: new NotFoundError('order'), status: 404, title: 'Not Found', details: { entity: 'order' } },
  {
    error: new UnknownProductsError([3, 7]),
    status: 422,
    title: 'Unprocessable Entity',
    details: { productIds: [3, 7] },
  },
  { error: new IdempotencyConflictError(), status: 409, title: 'Conflict', details: {} },
  {
    error: new InvalidStatusTransitionError('SHIPPED', 'CREATED'),
    status: 409,
    title: 'Conflict',
    details: { from: 'SHIPPED', to: 'CREATED' },
  },
  { error: new ConcurrentModificationError(), status: 409, title: 'Conflict', details: {} },
  { error: new EmailTakenError(), status: 409, title: 'Conflict', details: {} },
  { error: new InvalidCredentialsError(), status: 401, title: 'Unauthorized', details: {} },
  { error: new InvalidRefreshTokenError(), status: 401, title: 'Unauthorized', details: {} },
  { error: new RefreshTokenReusedError(), status: 401, title: 'Unauthorized', details: {} },
  { error: new InvalidCursorError(), status: 400, title: 'Bad Request', details: {} },
];

const BodySchema = z.object({
  name: z.string().min(1),
  qty: z.int().min(1),
  nested: z.object({ tags: z.array(z.string()) }),
});

const NeverValidSchema = z.object({}).refine(() => false, { message: 'never valid' });

class BigintDetailsError extends DomainError {
  readonly code = 'NOT_FOUND';
  readonly details = { count: 10n };

  constructor() {
    super('bigint details');
  }
}

class ThrowingDetailsError extends DomainError {
  readonly code = 'NOT_FOUND';

  get details(): Record<string, unknown> {
    throw new Error('getter secret');
  }

  constructor() {
    super('throwing details');
  }
}

const STATUS_ERRORS: readonly (readonly [string, unknown])[] = [
  ['418', 418],
  ['404', 404],
  ['499', 499],
  ['503', 503],
  ['500', 500],
  ['399', 399],
  ['600', 600],
  ['string', '404'],
  ['null', null],
];

const UNAVAILABLE = (await captureUnavailableDatabaseFailures()).map((failure, index) => ({
  ...failure,
  url: `/__test/db-unavailable/${String(index)}`,
}));
/** What the driver messages of UNAVAILABLE carry: the database host and the failure text, never meant for a client. */
const DRIVER_DETAILS: readonly string[] = [
  '127.0.0.1',
  'db.invalid',
  "Can't reach",
  'Connection terminated',
  'timeout exceeded',
  'Raw query failed',
  'Transaction API error',
  'Database error',
  'Too many database connections',
  TOO_MANY_CLIENTS.message,
  TERMINATED_BY_ADMIN,
  STARTING_UP.message,
];

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) {
    throw new Error('Expected an Error', { cause: error });
  }
  return error.message;
}

const testApp = buildTestApp();
const { app, rawLines, logLines } = testApp;

function linesOfRequest(requestId: unknown): LogLine[] {
  return logLines().filter((line) => line[REQUEST_ID_LOG_KEY] === requestId);
}

beforeAll(async () => {
  for (const { error } of DOMAIN_CASES) {
    app.get(`/__test/domain/${error.code}`, () => {
      throw error;
    });
  }
  app.post('/__test/zod', (request) => parseRequest(BodySchema, request.body));
  app.post('/__test/raw-zod', (request) => BodySchema.parse(request.body));
  app.post('/__test/refine', (request) => parseRequest(NeverValidSchema, request.body));
  app.post('/__test/echo', (request) => ({ received: true, body: request.body }));
  app.get('/__test/generic', () => {
    throw new Error('secret db detail');
  });
  app.get('/__test/throw-string', () => {
    // oxlint-disable-next-line typescript/only-throw-error -- the handler under test must cope with a thrown non-Error
    throw 'secret string';
  });
  app.get('/__test/throw-object', () => {
    // oxlint-disable-next-line typescript/only-throw-error -- the handler under test must cope with a thrown non-Error
    throw { secret: 'plain object' };
  });
  app.post('/__test/schema', { schema: { body: { type: 'object', required: ['a'] } } }, () => ({ ok: true }));
  app.get('/__test/async-reject', async () => {
    await Promise.resolve();
    throw new Error('secret async detail');
  });
  app.get('/__test/bigint-details', () => {
    throw new BigintDetailsError();
  });
  app.get(
    '/__test/unauthorized-log-fails',
    {
      onRequest: async (request) => {
        const failingInfo = (): never => {
          throw new Error('log sink failure');
        };
        request.log = new Proxy(request.log, {
          get: (target, property, receiver): unknown =>
            property === 'info' ? failingInfo : Reflect.get(target, property, receiver),
        });
      },
    },
    () => {
      throw new UnauthorizedError(TOKEN_TYPE_BEARER);
    },
  );
  app.get('/__test/unauthorized', () => {
    throw new UnauthorizedError();
  });
  app.get('/__test/unauthorized-bearer', () => {
    throw new UnauthorizedError(TOKEN_TYPE_BEARER);
  });
  app.get('/__test/unauthorized-basic', () => {
    throw new UnauthorizedError('Basic realm="admin"');
  });
  app.get('/__test/throwing-details', () => {
    throw new ThrowingDetailsError();
  });
  for (const { url, error } of UNAVAILABLE) {
    app.get(url, () => {
      throw error;
    });
  }
  for (const [name, statusCode] of STATUS_ERRORS) {
    app.get(`/__test/status/${name}`, () => {
      throw Object.assign(new Error('secret status detail'), { statusCode });
    });
  }
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

beforeEach(() => {
  rawLines.length = 0;
});

describe('domain errors', () => {
  it.each(DOMAIN_CASES.map((c) => [c.error.code, c] as const))(
    '%s becomes the exact problem+json body',
    async (code, expected) => {
      const response = await app.inject({ method: 'GET', url: `/__test/domain/${code}?x=1` });

      expect(response.statusCode).toBe(expected.status);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      const requestId = response.headers['x-request-id'];
      expect(requestId).toMatch(UUID_V4);
      expect(response.json()).toEqual({
        type: 'about:blank',
        title: expected.title,
        status: expected.status,
        code,
        detail: expected.error.message,
        instance: `/__test/domain/${code}`,
        requestId,
        details: expected.details,
      });
      expect(ProblemDetails.parse(response.json()).code).toBe(code);
    },
  );

  it('keeps the client-supplied request id in the body and header', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test/domain/NOT_FOUND',
      headers: { 'x-request-id': 'client-id-1' },
    });

    expect(response.headers['x-request-id']).toBe('client-id-1');
    expect(response.json()).toMatchObject({ requestId: 'client-id-1' });
  });

  it('logs a 4xx domain error at info level with the request id, and nothing at warn or above', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test/domain/NOT_FOUND',
      headers: { 'x-request-id': 'log-4xx' },
    });

    const lines = linesOfRequest('log-4xx');
    const levels = lines.map((line) => line['level']);
    const errorLine = lines.filter((line) => JSON.stringify(line).includes('order not found'));
    expect(response.statusCode).toBe(404);
    expect(errorLine.length).toBeGreaterThan(0);
    expect(errorLine.map((line) => line['level'])).toEqual(errorLine.map(() => LEVEL_INFO));
    expect(errorLine[0]).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      level: LEVEL_INFO,
      [REQUEST_ID_LOG_KEY]: 'log-4xx',
    });
    expect(levels.every((level) => level === LEVEL_INFO)).toBe(true);
  });
});

describe('validation errors', () => {
  it('turns a parseRequest failure into 400 VALIDATION_FAILED with exact issues', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/zod',
      payload: { name: '', qty: 0, nested: { tags: ['a', 5] } },
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      code: 'VALIDATION_FAILED',
      detail: VALIDATION_FAILED_DETAIL,
      instance: '/__test/zod',
      requestId: response.headers['x-request-id'],
      details: {
        issues: [
          { path: ['name'], message: 'Too small: expected string to have >=1 characters' },
          { path: ['qty'], message: 'Too small: expected number to be >=1' },
          { path: ['nested', 'tags', 1], message: 'Invalid input: expected string, received number' },
        ],
      },
    });
    expect(ProblemDetails.safeParse(response.json()).success).toBe(true);
  });

  it('accepts the boundary-valid body (last valid values) with 200', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/zod',
      payload: { name: 'x', qty: 1, nested: { tags: [] } },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ name: 'x', qty: 1, nested: { tags: [] } });
  });

  it('reports a path-less issue (refine on the whole object) as path []', async () => {
    const response = await app.inject({ method: 'POST', url: '/__test/refine', payload: {} });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      code: 'VALIDATION_FAILED',
      detail: VALIDATION_FAILED_DETAIL,
      instance: '/__test/refine',
      requestId: response.headers['x-request-id'],
      details: { issues: [{ path: [], message: 'never valid' }] },
    });
    expect(ProblemDetails.safeParse(response.json()).success).toBe(true);
  });

  it('echoes x-request-id on a validation response', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/zod',
      headers: { 'x-request-id': 'val-id' },
      payload: {},
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['x-request-id']).toBe('val-id');
    expect(response.json()).toMatchObject({ requestId: 'val-id' });
  });
});

describe('framework-level errors', () => {
  it('answers an unknown route with 404 ROUTE_NOT_FOUND problem+json', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/no/such/route?a=b',
      headers: { 'x-request-id': 'nf-id' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.headers['x-request-id']).toBe('nf-id');
    const body = ProblemDetails.parse(response.json());
    expect(body).toMatchObject({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'ROUTE_NOT_FOUND',
      instance: '/no/such/route',
      requestId: 'nf-id',
    });
  });

  it('answers a malformed JSON body with 400 BAD_REQUEST', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': JSON_CONTENT_TYPE },
      payload: '{"broken": ',
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    const body = ProblemDetails.parse(response.json());
    expect(body).toMatchObject({
      title: 'Bad Request',
      status: 400,
      code: 'BAD_REQUEST',
      instance: '/__test/echo',
      requestId: response.headers['x-request-id'],
    });
  });

  it('accepts a body of exactly the body limit (last valid size)', async () => {
    const payload = `"${'a'.repeat(BODY_LIMIT_BYTES - 2)}"`;

    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': JSON_CONTENT_TYPE },
      payload,
    });

    expect(Buffer.byteLength(payload)).toBe(BODY_LIMIT_BYTES);
    expect(response.statusCode).toBe(200);
  });

  it('rejects a body one byte over the limit with 413 PAYLOAD_TOO_LARGE', async () => {
    const payload = `"${'a'.repeat(BODY_LIMIT_BYTES - 1)}"`;

    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': JSON_CONTENT_TYPE },
      payload,
    });

    expect(Buffer.byteLength(payload)).toBe(BODY_LIMIT_BYTES + 1);
    expect(response.statusCode).toBe(413);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    const body = ProblemDetails.parse(response.json());
    expect(body).toMatchObject({
      title: 'Payload Too Large',
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      instance: '/__test/echo',
      requestId: response.headers['x-request-id'],
    });
  });

  it('answers an unroutable URL (/%) with a 400 problem+json carrying a requestId', async () => {
    // Fastify raises FST_ERR_BAD_URL (statusCode 400) for this path; it must still be a problem body.
    const response = await app.inject({ method: 'GET', url: '/%' });

    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    const requestId = response.headers['x-request-id'];
    expect(requestId).toMatch(UUID_V4);
    const body = ProblemDetails.parse(response.json());
    expect(body).toMatchObject({ status: 400, code: 'BAD_REQUEST', requestId, instance: '/%' });
  });

  it('logs a completion line for the unroutable URL (/%) with the same requestId and status 400', async () => {
    const response = await app.inject({ method: 'GET', url: '/%' });

    const requestId = response.headers['x-request-id'];
    const completed = linesOfRequest(requestId).filter((line) => line['msg'] === 'request completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ [REQUEST_ID_LOG_KEY]: requestId, res: { statusCode: 400 } });
  });
});

describe('unexpected errors', () => {
  it('hides everything about a generic Error behind 500 INTERNAL', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test/generic',
      headers: { 'x-request-id': 'err-500' },
    });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.headers['x-request-id']).toBe('err-500');
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL',
      instance: '/__test/generic',
      requestId: 'err-500',
    });
    expect(response.body).not.toContain('secret');
    expect(response.body).not.toContain('stack');
    expect(response.body).not.toMatch(/\bat\s.+\.ts/);
  });

  it('logs the message and stack at error level with the same requestId', async () => {
    await app.inject({ method: 'GET', url: '/__test/generic', headers: { 'x-request-id': 'log-500' } });

    const errorLines = linesOfRequest('log-500').filter((line) => line['level'] === LEVEL_ERROR);
    const text = JSON.stringify(errorLines);
    expect(errorLines.length).toBeGreaterThan(0);
    expect(text).toContain('secret db detail');
    expect(text).toMatch(/at .*error-handler|at .*\.ts/);
  });

  it('treats a raw ZodError (internal data bug) as 500 INTERNAL without leaking issues', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/raw-zod',
      headers: { 'x-request-id': 'raw-zod' },
      payload: { name: '', qty: 0, nested: { tags: [] } },
    });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL',
      instance: '/__test/raw-zod',
      requestId: 'raw-zod',
    });
    expect(response.body).not.toContain('Too small');
    expect(response.body).not.toContain('issues');
  });

  it('logs a raw ZodError at error level with its stack and the same requestId', async () => {
    await app.inject({
      method: 'POST',
      url: '/__test/raw-zod',
      headers: { 'x-request-id': 'raw-zod-log' },
      payload: { name: '', qty: 0, nested: { tags: [] } },
    });

    const errorLines = linesOfRequest('raw-zod-log').filter((line) => line['level'] === LEVEL_ERROR);
    const text = JSON.stringify(errorLines);
    expect(errorLines.length).toBeGreaterThan(0);
    expect(text).toContain('Too small');
    expect(text).toMatch(/at .*\.ts/);
  });

  it.each([
    ['a string', '/__test/throw-string', 'secret string'],
    ['a plain object', '/__test/throw-object', 'plain object'],
  ])('turns a thrown non-Error (%s) into 500 INTERNAL and keeps serving', async (_name, url, secret) => {
    const failed = await app.inject({ method: 'GET', url });
    const next = await app.inject({ method: 'GET', url: '/health' });

    expect(failed.statusCode).toBe(500);
    expect(failed.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(ProblemDetails.parse(failed.json())).toMatchObject({ status: 500, code: 'INTERNAL' });
    expect(failed.body).not.toContain(secret);
    expect(next.statusCode).toBe(200);
    expect(next.json()).toEqual({ status: 'ok' });
  });
});

describe('database unavailable', () => {
  it.each(UNAVAILABLE)(
    'answers $name with 503 SERVICE_UNAVAILABLE, Retry-After and a fixed detail',
    async ({ url }) => {
      // Act
      const response = await app.inject({ method: 'GET', url, headers: { 'x-request-id': 'db-down' } });

      // Assert
      expect(response.statusCode).toBe(503);
      expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
      expect(response.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
      expect(response.headers['x-request-id']).toBe('db-down');
      expect(response.json()).toStrictEqual({
        type: 'about:blank',
        title: 'Service Unavailable',
        status: 503,
        code: SERVICE_UNAVAILABLE_CODE,
        detail: DATABASE_UNAVAILABLE_DETAIL,
        instance: url,
        requestId: 'db-down',
      });
      for (const detail of DRIVER_DETAILS) expect(response.body).not.toContain(detail);
    },
  );

  it.each(UNAVAILABLE)(
    'logs the original error of $name once at error level, never as a client problem',
    async ({ url, error }) => {
      // Act
      await app.inject({ method: 'GET', url, headers: { 'x-request-id': 'db-down-log' } });

      // Assert: pino appends the messages of the error's causes to its own.
      const lines = linesOfRequest('db-down-log');
      const errorLines = lines.filter((line) => line['level'] === LEVEL_ERROR);
      expect(errorLines).toHaveLength(1);
      expect(errorLines[0]).toMatchObject({
        msg: 'Unhandled error',
        err: { message: expect.stringContaining(messageOf(error)) },
      });
      expect(lines.filter((line) => line['msg'] === DATABASE_UNAVAILABLE_DETAIL)).toEqual([]);
    },
  );

  it.each(UNAVAILABLE)(
    'marks the error line of $name with dbFailure only when it is a statement timeout',
    async ({ name, url }) => {
      // Act
      await app.inject({ method: 'GET', url, headers: { 'x-request-id': 'db-failure-field' } });

      // Assert: an always-slow query shows up as its own kind of 503 in the logs.
      const errorLines = linesOfRequest('db-failure-field').filter((line) => line['level'] === LEVEL_ERROR);
      expect(errorLines.map((line) => line['dbFailure'])).toEqual([
        name.startsWith('statement timeout') ? DB_FAILURE_STATEMENT_TIMEOUT : undefined,
      ]);
    },
  );

  it('a 500 still carries no Retry-After', async () => {
    // Act
    const response = await app.inject({ method: 'GET', url: '/__test/generic' });

    // Assert
    expect(response.statusCode).toBe(500);
    expect(response.headers['retry-after']).toBeUndefined();
  });
});

describe('x-request-id on error responses', () => {
  it('replaces duplicated x-request-id headers (array) with a fresh UUID', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/no/such/route',
      headers: { 'x-request-id': ['dup-one', 'dup-two'] },
    });

    const requestId = response.headers['x-request-id'];
    expect(response.statusCode).toBe(404);
    expect(requestId).toMatch(UUID_V4);
    expect(response.json()).toMatchObject({ requestId });
  });
});

describe('Fastify errors keep their 4xx status', () => {
  it('answers an unsupported content type with 415 UNSUPPORTED_MEDIA_TYPE, logged at info', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': 'text/xml', 'x-request-id': 'xml-415' },
      payload: '<a/>',
    });

    expect(response.statusCode).toBe(415);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(ProblemDetails.parse(response.json())).toMatchObject({
      type: 'about:blank',
      title: 'Unsupported Media Type',
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      instance: '/__test/echo',
      requestId: 'xml-415',
    });
    const levels = linesOfRequest('xml-415').map((line) => line['level']);
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.every((level) => level === LEVEL_INFO)).toBe(true);
  });

  it('answers an empty body with content-type application/json as 400 BAD_REQUEST', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': JSON_CONTENT_TYPE, 'x-request-id': 'empty-json' },
      payload: '',
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(ProblemDetails.parse(response.json())).toMatchObject({
      title: 'Bad Request',
      status: 400,
      code: 'BAD_REQUEST',
      instance: '/__test/echo',
      requestId: 'empty-json',
    });
  });

  it('answers a Fastify JSON-schema body failure as 400 BAD_REQUEST, and accepts the valid body', async () => {
    const invalid = await app.inject({ method: 'POST', url: '/__test/schema', payload: {} });
    const valid = await app.inject({ method: 'POST', url: '/__test/schema', payload: { a: 1 } });

    expect(invalid.statusCode).toBe(400);
    expect(invalid.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(ProblemDetails.parse(invalid.json())).toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
      instance: '/__test/schema',
      requestId: invalid.headers['x-request-id'],
    });
    expect(valid.statusCode).toBe(200);
  });
});

describe('errors whose statusCode must not be trusted', () => {
  it.each([
    ['404 on a plain Error', '404'],
    ['418 on a plain Error', '418'],
    ['499 on a plain Error', '499'],
    ['503 (5xx)', '503'],
    ['500', '500'],
    ['399 (first below 4xx)', '399'],
    ['600 (above 599)', '600'],
    ['a numeric string', 'string'],
    ['null', 'null'],
  ])('turns statusCode %s into 500 INTERNAL without detail or message', async (_name, route) => {
    const response = await app.inject({
      method: 'GET',
      url: `/__test/status/${route}`,
      headers: { 'x-request-id': `sc-${route}` },
    });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL',
      instance: `/__test/status/${route}`,
      requestId: `sc-${route}`,
    });
    expect(response.body).not.toContain('secret');
    const errorLines = linesOfRequest(`sc-${route}`).filter((line) => line['level'] === LEVEL_ERROR);
    const text = JSON.stringify(errorLines);
    expect(errorLines.length).toBeGreaterThan(0);
    expect(text).toContain('secret status detail');
    expect(text).toMatch(/at .*\.ts/);
  });
});

describe('failures while building the problem response', () => {
  it.each([
    ['details contain a bigint', '/__test/bigint-details', 'bigint details'],
    ['the details getter throws', '/__test/throwing-details', 'getter secret'],
  ])('still sends a 500 problem+json INTERNAL when %s', async (_name, url, innerMessage) => {
    const response = await app.inject({ method: 'GET', url, headers: { 'x-request-id': 'build-fail' } });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.headers['x-request-id']).toBe('build-fail');
    const body = ProblemDetails.parse(response.json());
    expect(body).toMatchObject({ status: 500, code: 'INTERNAL', requestId: 'build-fail' });
    expect(body.detail).toBeUndefined();
    expect(response.body).not.toContain(innerMessage);
    expect(response.body).not.toContain('getter secret');
    const errorLines = linesOfRequest('build-fail').filter((line) => line['level'] === LEVEL_ERROR);
    expect(errorLines.length).toBeGreaterThan(0);
  });
});

describe('UnauthorizedError challenge', () => {
  const EXPECTED_DETAIL = 'Authentication required';

  it('answers 401 UNAUTHORIZED without www-authenticate when no challenge is given', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test/unauthorized',
      headers: { 'x-request-id': 'u-none' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Unauthorized',
      status: 401,
      code: 'UNAUTHORIZED',
      detail: EXPECTED_DETAIL,
      instance: '/__test/unauthorized',
      requestId: 'u-none',
    });
  });

  it('sets www-authenticate to the given challenge', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test/unauthorized-bearer',
      headers: { 'x-request-id': 'u-bearer' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe(TOKEN_TYPE_BEARER);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Unauthorized',
      status: 401,
      code: 'UNAUTHORIZED',
      detail: EXPECTED_DETAIL,
      instance: '/__test/unauthorized-bearer',
      requestId: 'u-bearer',
    });
  });

  it('passes an arbitrary challenge through verbatim', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/unauthorized-basic' });

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Basic realm="admin"');
  });

  it('gives bodies that are equal apart from instance and requestId with and without a challenge', async () => {
    const none = await app.inject({ method: 'GET', url: '/__test/unauthorized' });
    const bearer = await app.inject({ method: 'GET', url: '/__test/unauthorized-bearer' });

    const { requestId: noneId, instance: noneInstance, ...noneRest } = ProblemDetails.parse(none.json());
    const { requestId: bearerId, instance: bearerInstance, ...bearerRest } = ProblemDetails.parse(bearer.json());
    expect(noneRest).toEqual(bearerRest);
    expect(noneId).toBe(none.headers['x-request-id']);
    expect(bearerId).toBe(bearer.headers['x-request-id']);
    expect(noneInstance).toBe('/__test/unauthorized');
    expect(bearerInstance).toBe('/__test/unauthorized-bearer');
  });

  it('has no www-authenticate header on the fallback 500 after a failure while building a 401 problem', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/unauthorized-log-fails' });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(ProblemDetails.parse(response.json())).toMatchObject({ status: 500, code: 'INTERNAL' });
    expect(response.headers['www-authenticate']).toBeUndefined();
  });
});

describe('other failure shapes', () => {
  it('turns a rejected async handler into 500 INTERNAL problem+json', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/async-reject' });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(ProblemDetails.parse(response.json())).toMatchObject({ status: 500, code: 'INTERNAL' });
    expect(response.body).not.toContain('secret');
  });

  it.each([
    ['an erroring route', '/__test/generic', 500],
    ['an unknown route', '/no/such/route', 404],
  ])('answers HEAD on %s with the status, an empty body and x-request-id', async (_name, url, status) => {
    const response = await app.inject({ method: 'HEAD', url, headers: { 'x-request-id': 'head-id' } });

    expect(response.statusCode).toBe(status);
    expect(response.body).toBe('');
    expect(response.headers['x-request-id']).toBe('head-id');
  });
});
