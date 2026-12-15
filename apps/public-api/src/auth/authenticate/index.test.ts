import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { InvalidCredentialsError, MS_PER_SECOND, REQUEST_ID_LOG_KEY } from '@orders/core';
import { TOKEN_TYPE_BEARER, ProblemDetails } from '@orders/contracts';
import { ACCESS_TOKEN_TTL_SECONDS, signAccessToken } from '../access-token/index.ts';
import { BEARER_CHALLENGE, authenticate } from './index.ts';
import { buildTestApp, OTHER_SECRET, TEST_JWT_SECRET, TEST_NOW } from '../../testing/build-test-app/index.ts';
import { LEVEL_INFO, PROBLEM_JSON, UNAUTHORIZED_PROBLEM, UUID_V4 } from '@orders/core/testing';
import { NEVER_EXISTED_USER_ID, bearerAuthorization } from '../../testing/auth/index.ts';
import type { AuthorizationCase } from '../../testing/types.ts';

const USER_ID = 42;

// The routes below exist only in this test, so the OpenAPI guard leaves them out.
const testApp = buildTestApp({ testRoutes: ['GET /__test/me', 'GET /__test/invalid-credentials'] });
const { app, rawLines, logLines } = testApp;

function secondsBeforeNow(seconds: number): Date {
  return new Date(TEST_NOW.getTime() - seconds * MS_PER_SECOND);
}

async function validToken(userId: number = USER_ID): Promise<string> {
  return signAccessToken(TEST_JWT_SECRET, { userId, now: TEST_NOW });
}

async function getMe(authorization?: string): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'GET',
    url: '/__test/me',
    headers: authorization === undefined ? {} : { authorization },
  });
}

function bodyWithoutRequestId(body: unknown): Record<string, unknown> {
  // toEqual treats an undefined property as absent, so this drops requestId from the comparison.
  return { ...ProblemDetails.parse(body), requestId: undefined };
}

const EXPECTED_UNAUTHORIZED = { ...UNAUTHORIZED_PROBLEM, instance: '/__test/me' };

const REJECTED_CASES: readonly AuthorizationCase[] = [
  { name: 'no Authorization header', authorization: async () => undefined },
  { name: 'empty header value', authorization: async () => '' },
  { name: 'scheme only', authorization: async () => 'Bearer' },
  { name: 'scheme and one space, no token', authorization: async () => 'Bearer ' },
  { name: 'two spaces before the token', authorization: async () => `Bearer  ${await validToken()}` },
  { name: 'tab instead of the space', authorization: async () => `Bearer\t${await validToken()}` },
  { name: 'trailing space after the token', authorization: async () => `Bearer ${await validToken()} ` },
  { name: 'Basic scheme', authorization: async () => `Basic ${await validToken()}` },
  { name: 'token with an inner space', authorization: async () => 'Bearer a b' },
  { name: 'token without a scheme', authorization: async () => validToken() },
  { name: 'not a JWT', authorization: async () => bearerAuthorization('not-a-jwt') },
  {
    name: 'expired token',
    authorization: async () =>
      bearerAuthorization(
        await signAccessToken(TEST_JWT_SECRET, { userId: USER_ID, now: secondsBeforeNow(ACCESS_TOKEN_TTL_SECONDS) }),
      ),
  },
  {
    name: 'token signed with another secret',
    authorization: async () =>
      bearerAuthorization(await signAccessToken(OTHER_SECRET, { userId: USER_ID, now: TEST_NOW })),
  },
];

beforeAll(async () => {
  app.get('/__test/me', async (request) => ({
    userId: await authenticate(request, { jwtSecret: TEST_JWT_SECRET, now: () => TEST_NOW }),
  }));
  app.get('/__test/invalid-credentials', () => {
    throw new InvalidCredentialsError();
  });
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('authenticate: accepted credentials', () => {
  it.each([TOKEN_TYPE_BEARER, 'bearer', 'BEARER', 'bEaReR'])('accepts a valid token with scheme %s', async (scheme) => {
    const token = await validToken();

    const response = await getMe(`${scheme} ${token}`);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: USER_ID });
  });

  it('accepts a token issued 899 seconds ago (last valid second)', async () => {
    const token = await signAccessToken(TEST_JWT_SECRET, {
      userId: USER_ID,
      now: secondsBeforeNow(ACCESS_TOKEN_TTL_SECONDS - 1),
    });

    const response = await getMe(bearerAuthorization(token));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: USER_ID });
  });

  it('accepts a token for a user that does not exist (authenticate is stateless)', async () => {
    const usersBefore = await testApp.prisma.user.count();
    const token = await validToken(NEVER_EXISTED_USER_ID);

    const response = await getMe(bearerAuthorization(token));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: NEVER_EXISTED_USER_ID });
    expect(await testApp.prisma.user.count()).toBe(usersBefore);
  });
});

describe('authenticate: rejected credentials', () => {
  it.each(REJECTED_CASES)('answers 401 with the full problem body for $name', async ({ authorization }) => {
    const header = await authorization();

    const response = await getMe(header);

    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.headers['www-authenticate']).toBe(BEARER_CHALLENGE);
    expect(bodyWithoutRequestId(response.json())).toEqual(EXPECTED_UNAUTHORIZED);
    expect(response.json()).not.toHaveProperty('details');
    expect(ProblemDetails.parse(response.json()).requestId).toBe(response.headers['x-request-id']);
  });

  it('gives identical bodies (except requestId) for every rejection reason', async () => {
    const bodies: Record<string, unknown>[] = [];
    for (const { authorization } of REJECTED_CASES) {
      const response = await getMe(await authorization());
      bodies.push(bodyWithoutRequestId(response.json()));
    }

    expect(bodies).toHaveLength(REJECTED_CASES.length);
    expect(bodies).toEqual(REJECTED_CASES.map(() => EXPECTED_UNAUTHORIZED));
  });

  it.each([
    // Non-ASCII on purpose: Cyrillic is outside Latin-1, and such a token must get the same 401 as any bad token.
    ['a non-ASCII token', bearerAuthorization('ТОКЕН')],
    ['a 10 KB token', bearerAuthorization('a'.repeat(10_240))],
  ])('rejects %s with the same 401 body', async (_name, authorization) => {
    const response = await getMe(authorization);

    expect(response.statusCode).toBe(401);
    expect(bodyWithoutRequestId(response.json())).toEqual(EXPECTED_UNAUTHORIZED);
  });

  it('rejects a token issued exactly 900 seconds ago (first expired second)', async () => {
    const token = await signAccessToken(TEST_JWT_SECRET, {
      userId: USER_ID,
      now: secondsBeforeNow(ACCESS_TOKEN_TTL_SECONDS),
    });

    const response = await getMe(bearerAuthorization(token));

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('authenticate: logging', () => {
  it('logs a 401 at info level with the request id and never writes the token', async () => {
    const token = await signAccessToken(OTHER_SECRET, { userId: USER_ID, now: TEST_NOW });
    rawLines.length = 0;

    const response = await getMe(bearerAuthorization(token));

    const requestId = ProblemDetails.parse(response.json()).requestId;
    expect(requestId).toMatch(UUID_V4);
    const ofRequest = logLines().filter((line) => line[REQUEST_ID_LOG_KEY] === requestId);
    expect(ofRequest.filter((line) => line['code'] === 'UNAUTHORIZED')).toEqual([
      expect.objectContaining({
        level: LEVEL_INFO,
        status: 401,
        code: 'UNAUTHORIZED',
        [REQUEST_ID_LOG_KEY]: requestId,
      }),
    ]);
    const signature = token.split('.')[2] ?? '';
    expect(signature).not.toBe('');
    expect(rawLines.join('')).not.toContain(token);
    expect(rawLines.join('')).not.toContain(signature);
  });

  it('never writes an accepted token to the log either', async () => {
    const token = await validToken();
    rawLines.length = 0;

    const response = await getMe(bearerAuthorization(token));

    expect(response.statusCode).toBe(200);
    expect(rawLines.length).toBeGreaterThan(0);
    expect(rawLines.join('')).not.toContain(token);
  });
});

describe('domain 401 regression', () => {
  it('InvalidCredentialsError stays 401 INVALID_CREDENTIALS without www-authenticate', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/invalid-credentials' });

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBeUndefined();
    expect(response.headers['content-type']).toMatch(PROBLEM_JSON);
    expect(response.json()).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
  });
});
