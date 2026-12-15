import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HTTPMethods, LightMyRequestResponse } from 'fastify';
import { MS_PER_SECOND } from '@orders/core';
import { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from '@orders/core/http';
import {
  DATABASE_UNAVAILABLE_DETAIL,
  JSON_CONTENT_TYPE,
  SERVICE_UNAVAILABLE_CODE,
  expectProblem,
  expectUnauthorizedProblem,
  unreachableDatabaseUrl,
} from '@orders/core/testing';
import { BEARER_CHALLENGE } from '../../../auth/authenticate/index.ts';
import { ACCESS_TOKEN_TTL_SECONDS, signAccessToken } from '../../../auth/access-token/index.ts';
import { buildTestApp, OTHER_SECRET, TEST_JWT_SECRET, TEST_NOW } from '../../../testing/build-test-app/index.ts';
import { bearerAuthorization } from '../../../testing/auth/index.ts';
import type { AuthorizationCase } from '../../../testing/types.ts';

// The app's Prisma client points at a closed port: any database query fails at once with a connection error.
// A request that still answers 401 therefore never asked the database (F5: JWT first, then the user lookup).
const testApp = buildTestApp({ databaseUrl: await unreachableDatabaseUrl() });
const { app } = testApp;

const SIGNED_USER_ID = 1;

const BAD_CREDENTIALS: readonly AuthorizationCase[] = [
  { name: 'no Authorization header', authorization: async () => undefined },
  { name: 'a malformed token', authorization: async () => bearerAuthorization('not-a-jwt') },
  {
    name: 'a token signed with another secret',
    authorization: async () =>
      bearerAuthorization(await signAccessToken(OTHER_SECRET, { userId: SIGNED_USER_ID, now: TEST_NOW })),
  },
  {
    name: 'an expired token',
    authorization: async () =>
      bearerAuthorization(
        await signAccessToken(TEST_JWT_SECRET, {
          userId: SIGNED_USER_ID,
          now: new Date(TEST_NOW.getTime() - ACCESS_TOKEN_TTL_SECONDS * MS_PER_SECOND),
        }),
      ),
  },
];

interface JsonBody {
  readonly contentType: string;
  readonly payload: string;
}

const VALID_ORDER: JsonBody = { contentType: JSON_CONTENT_TYPE, payload: '{"items":[{"productId":1,"quantity":1}]}' };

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
  expectUnauthorizedProblem(response, { url, challenge: BEARER_CHALLENGE });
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

    const response = await send('GET', '/orders', bearerAuthorization(token));

    const problem = expectProblem(response, 503, SERVICE_UNAVAILABLE_CODE);
    expect(problem.detail).toBe(DATABASE_UNAVAILABLE_DETAIL);
    expect(response.headers['retry-after']).toBe(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS));
  });

  it.each(CASES)('answers 401 to $method $url with $credential', async ({ method, url, authorization, body }) => {
    const response = await send(method, url, await authorization(), body);

    expectBearer401(response, url);
  });

  it.each(BAD_CREDENTIALS)(
    'answers 401 (not 415) to POST /orders with a text/plain body and $name',
    async ({ authorization }) => {
      const response = await send('POST', '/orders', await authorization(), {
        contentType: 'text/plain',
        payload: 'x',
      });

      expectBearer401(response, '/orders');
    },
  );

  it.each(BAD_CREDENTIALS)('answers 401 to HEAD /orders with $name', async ({ authorization }) => {
    const response = await send('HEAD', '/orders', await authorization());

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe(BEARER_CHALLENGE);
  });
});
