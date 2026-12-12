import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HTTPMethods, LightMyRequestResponse } from 'fastify';
import { ProblemDetails } from '@orders/contracts';
import { MS_PER_SECOND } from '@orders/core';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '@orders/core/http';
import { expectProblem, unreachableDatabaseUrl } from '@orders/core/testing';
import { ACCESS_TOKEN_TTL_SECONDS, signAccessToken } from '../../../auth/access-token/index.ts';
import { buildTestApp, TEST_JWT_SECRET, TEST_NOW } from '../../../testing/build-test-app/index.ts';

// The app's Prisma client points at a closed port: any database query fails at once with a connection error.
// A request that still answers 401 therefore never asked the database (F5: JWT first, then the user lookup).
const testApp = buildTestApp({ databaseUrl: await unreachableDatabaseUrl() });
const { app } = testApp;

const OTHER_SECRET = 'another-secret-another-secret-another-0123456789';
const SIGNED_USER_ID = 1;

interface Credential {
  readonly name: string;
  readonly authorization: () => Promise<string | undefined>;
}

const BAD_CREDENTIALS: readonly Credential[] = [
  { name: 'no Authorization header', authorization: async () => undefined },
  { name: 'a malformed token', authorization: async () => 'Bearer not-a-jwt' },
  {
    name: 'a token signed with another secret',
    authorization: async () => `Bearer ${await signAccessToken(OTHER_SECRET, { userId: SIGNED_USER_ID, now: TEST_NOW })}`,
  },
  {
    name: 'an expired token',
    authorization: async () =>
      `Bearer ${await signAccessToken(TEST_JWT_SECRET, { userId: SIGNED_USER_ID, now: new Date(TEST_NOW.getTime() - ACCESS_TOKEN_TTL_SECONDS * MS_PER_SECOND) })}`,
  },
];

interface JsonBody {
  readonly contentType: string;
  readonly payload: string;
}

const VALID_ORDER: JsonBody = { contentType: 'application/json', payload: '{"items":[{"productId":1,"quantity":1}]}' };

const ROUTES: readonly { readonly method: HTTPMethods; readonly url: string; readonly body?: JsonBody }[] = [
  { method: 'GET', url: '/orders' },
  { method: 'GET', url: '/orders/1' },
  { method: 'GET', url: '/orders/1/history' },
  { method: 'POST', url: '/orders', body: VALID_ORDER },
];

const CASES = BAD_CREDENTIALS.flatMap((credential) =>
  ROUTES.map((route) => ({ ...route, credential: credential.name, authorization: credential.authorization })),
);

async function send(
  method: HTTPMethods,
  url: string,
  authorization: string | undefined,
  body?: JsonBody,
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { 'idempotency-key': 'unreachable-db-key' };
  if (authorization !== undefined) headers.authorization = authorization;
  if (body !== undefined) headers['content-type'] = body.contentType;
  return app.inject({ method, url, headers, payload: body?.payload });
}

function expectBearer401(response: LightMyRequestResponse, url: string): void {
  expect(response.statusCode).toBe(401);
  expect(response.headers['www-authenticate']).toBe('Bearer');
  expect(ProblemDetails.parse(response.json())).toEqual({
    type: 'about:blank',
    title: 'Unauthorized',
    status: 401,
    code: 'UNAUTHORIZED',
    detail: 'Authentication required',
    instance: url,
    requestId: response.headers['x-request-id'],
  });
}

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('a bad token is refused without a database query (Postgres unreachable)', () => {
  it('reaches the broken database with a well-signed token: GET /orders answers 503 SERVICE_UNAVAILABLE (the setup is real)', async () => {
    const token = await signAccessToken(TEST_JWT_SECRET, { userId: SIGNED_USER_ID, now: TEST_NOW });

    const response = await send('GET', '/orders', `Bearer ${token}`);

    const problem = expectProblem(response, 503, 'SERVICE_UNAVAILABLE');
    expect(problem.detail).toBe('Database unavailable');
    expect(response.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
  });

  it.each(CASES)('answers 401 to $method $url with $credential', async ({ method, url, authorization, body }) => {
    const response = await send(method, url, await authorization(), body);

    expectBearer401(response, url);
  });

  it.each(BAD_CREDENTIALS)('answers 401 (not 415) to POST /orders with a text/plain body and $name', async ({ authorization }) => {
    const response = await send('POST', '/orders', await authorization(), { contentType: 'text/plain', payload: 'x' });

    expectBearer401(response, '/orders');
  });

  it.each(BAD_CREDENTIALS)('answers 401 to HEAD /orders with $name', async ({ authorization }) => {
    const response = await send('HEAD', '/orders', await authorization());

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer');
  });
});
