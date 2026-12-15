import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { MS_PER_DAY, REFRESH_TOKEN_TTL_MS, registerUser } from '@orders/core';
import {
  MAX_EMAIL_LENGTH,
  MAX_USER_NAME_LENGTH,
  TOKEN_TYPE_BEARER,
  ProblemDetails,
  TokenResponse,
} from '@orders/contracts';
import type { RegisterRequest } from '@orders/contracts';
import {
  ANNA,
  BORIS,
  JSON_CONTENT_TYPE,
  expectedSha256Hex,
  truncateAll,
  bodyOf,
  expectProblem,
  issuePaths,
} from '@orders/core/testing';
import { ACCESS_TOKEN_TTL_SECONDS, verifyAccessToken } from '../../auth/access-token/index.ts';
import { buildTestApp, TEST_JWT_SECRET, TEST_NOW } from '../../testing/build-test-app/index.ts';
import { TEST_PASSWORD } from '../../testing/auth/index.ts';

const EMAIL = ANNA.email;
const REJECTED_PASSWORD = 'secret-1234';
const FAMILY_EXPIRES_AT = new Date(TEST_NOW.getTime() + REFRESH_TOKEN_TTL_MS);

let currentNow = TEST_NOW;
const testApp = buildTestApp({ now: () => currentNow });
const { app, prisma, rawLines } = testApp;

const ANNA_CREDENTIALS: RegisterRequest = { email: EMAIL, name: ANNA.name, password: TEST_PASSWORD };
/** The domain part of EMAIL, `@` included: a padded local part in front of it is still a valid address. */
const EMAIL_DOMAIN = EMAIL.slice(EMAIL.indexOf('@'));
// U+0000 made PostgreSQL refuse the INSERT (SQLSTATE 22021, a 500); a lone surrogate is not well-formed UTF-16.
const NUL = '\u0000';
const LONE_SURROGATE = '\uD800';

/** A valid address of exactly `length` characters. */
function emailOf(length: number): string {
  return `${'e'.repeat(length - EMAIL_DOMAIN.length)}${EMAIL_DOMAIN}`;
}

async function postJson(url: string, payload: unknown): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    payload: JSON.stringify(payload),
    headers: { 'content-type': JSON_CONTENT_TYPE },
  });
}

async function register(credentials: RegisterRequest = ANNA_CREDENTIALS): Promise<LightMyRequestResponse> {
  return postJson('/auth/register', credentials);
}

async function login(email: string, password: string): Promise<LightMyRequestResponse> {
  return postJson('/auth/login', { email, password });
}

async function refresh(refreshToken: string): Promise<LightMyRequestResponse> {
  return postJson('/auth/refresh', { refreshToken });
}

async function logout(refreshToken: string): Promise<LightMyRequestResponse> {
  return postJson('/auth/logout', { refreshToken });
}

function tokensOf(response: LightMyRequestResponse): TokenResponse {
  expect(response.statusCode).toBeLessThan(300);
  return TokenResponse.parse(bodyOf(response));
}

async function registerAnna(): Promise<TokenResponse> {
  return tokensOf(await register());
}

function withoutRequestId(response: LightMyRequestResponse): unknown {
  return { ...ProblemDetails.parse(bodyOf(response)), requestId: undefined };
}

async function counts(): Promise<{ users: number; refreshTokens: number }> {
  return { users: await prisma.user.count(), refreshTokens: await prisma.refreshToken.count() };
}

async function refreshRows(): Promise<
  {
    id: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    revokedAt: Date | null;
    replacedById: string | null;
  }[]
> {
  return prisma.refreshToken.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true, familyId: true, tokenHash: true, expiresAt: true, revokedAt: true, replacedById: true },
  });
}

// After a replay (or concurrent loser) both family rows are revoked and the old one points at its replacement.
async function expectRotatedFamilyRevoked(oldToken: string, newToken: string): Promise<void> {
  const rows = await refreshRows();
  expect(rows).toHaveLength(2);
  const [oldRow, newRow] = rows;
  expect(rows).toEqual([
    {
      id: oldRow?.id,
      familyId: oldRow?.familyId,
      tokenHash: expectedSha256Hex(oldToken),
      expiresAt: FAMILY_EXPIRES_AT,
      revokedAt: TEST_NOW,
      replacedById: newRow?.id,
    },
    {
      id: newRow?.id,
      familyId: oldRow?.familyId,
      tokenHash: expectedSha256Hex(newToken),
      expiresAt: FAMILY_EXPIRES_AT,
      revokedAt: TEST_NOW,
      replacedById: null,
    },
  ]);
}

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  currentNow = TEST_NOW;
  await truncateAll();
  await testApp.flushRedis();
  rawLines.length = 0;
});

afterAll(async () => {
  await testApp.close();
});

describe('POST /auth/register', () => {
  it('answers 201 with a TokenResponse whose access token belongs to the new user', async () => {
    const response = await register({ email: '  Anna@Example.COM ', name: ANNA.name, password: TEST_PASSWORD });

    expect(response.statusCode).toBe(201);
    const tokens = TokenResponse.parse(bodyOf(response));
    expect(tokens.tokenType).toBe(TOKEN_TYPE_BEARER);
    expect(tokens.expiresIn).toBe(ACCESS_TOKEN_TTL_SECONDS);
    expect(tokens.refreshExpiresAt).toBe(FAMILY_EXPIRES_AT.toISOString());
    const users = await prisma.user.findMany({ select: { id: true, email: true, name: true, passwordHash: true } });
    expect(users).toHaveLength(1);
    const [user] = users;
    expect(user?.email).toBe(EMAIL);
    expect(user?.name).toBe(ANNA.name);
    expect(user?.passwordHash).not.toBe(TEST_PASSWORD);
    expect(user?.passwordHash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW })).resolves.toBe(
      user?.id,
    );
  });

  it('stores exactly one refresh token, hashed, for the new user', async () => {
    const tokens = await registerAnna();

    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { id: true } });
    const rows = await prisma.refreshToken.findMany({
      select: { userId: true, tokenHash: true, expiresAt: true, revokedAt: true },
    });
    expect(rows).toEqual([
      {
        userId: user.id,
        tokenHash: expectedSha256Hex(tokens.refreshToken),
        expiresAt: FAMILY_EXPIRES_AT,
        revokedAt: null,
      },
    ]);
    expect(rows[0]?.tokenHash).not.toBe(tokens.refreshToken);
  });

  it('issues a refresh token that works on /auth/refresh', async () => {
    const tokens = await registerAnna();

    const response = await refresh(tokens.refreshToken);

    expect(response.statusCode).toBe(200);
    expect(TokenResponse.parse(bodyOf(response)).refreshToken).not.toBe(tokens.refreshToken);
  });

  it('stores the name trimmed', async () => {
    await register({ ...ANNA_CREDENTIALS, name: `  ${ANNA.name}  ` });

    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { name: true } });
    expect(user.name).toBe(ANNA.name);
  });

  it.each([
    { length: 12, label: 'minimum password length (12)' },
    { length: 128, label: 'maximum password length (128)' },
  ])('accepts the $label', async ({ length }) => {
    const response = await register({ ...ANNA_CREDENTIALS, password: 'p'.repeat(length) });

    expect(response.statusCode).toBe(201);
    expect((await counts()).users).toBe(1);
  });

  it('accepts a name of 200 characters', async () => {
    const response = await register({ ...ANNA_CREDENTIALS, name: 'n'.repeat(MAX_USER_NAME_LENGTH) });

    expect(response.statusCode).toBe(201);
    expect((await counts()).users).toBe(1);
  });

  it.each([
    { name: 'password of 11 characters', body: { ...ANNA_CREDENTIALS, password: 'p'.repeat(11) }, path: 'password' },
    { name: 'password of 129 characters', body: { ...ANNA_CREDENTIALS, password: 'p'.repeat(129) }, path: 'password' },
    { name: 'whitespace-only name', body: { ...ANNA_CREDENTIALS, name: '   ' }, path: 'name' },
    {
      name: 'name of 201 characters',
      body: { ...ANNA_CREDENTIALS, name: 'n'.repeat(MAX_USER_NAME_LENGTH + 1) },
      path: 'name',
    },
    { name: 'invalid email', body: { ...ANNA_CREDENTIALS, email: 'not-an-email' }, path: 'email' },
    { name: 'missing password', body: { email: EMAIL, name: ANNA.name }, path: 'password' },
  ])('rejects $name with 400 VALIDATION_FAILED and creates nothing', async ({ body, path }) => {
    const response = await postJson('/auth/register', body);

    const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(JSON.stringify(problem.details)).toContain(`"${path}"`);
    expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
  });

  it.each([
    { name: 'a name with U+0000', body: { ...ANNA_CREDENTIALS, name: `A${NUL}B` }, path: 'name' },
    { name: 'a name with a lone surrogate', body: { ...ANNA_CREDENTIALS, name: `A${LONE_SURROGATE}B` }, path: 'name' },
    {
      name: 'a password with U+0000',
      body: { ...ANNA_CREDENTIALS, password: `${TEST_PASSWORD}${NUL}` },
      path: 'password',
    },
    { name: 'an email with U+0000', body: { ...ANNA_CREDENTIALS, email: `an${NUL}na@example.com` }, path: 'email' },
    {
      name: 'an email of 255 characters',
      body: { ...ANNA_CREDENTIALS, email: emailOf(MAX_EMAIL_LENGTH + 1) },
      path: 'email',
    },
    { name: 'an email of 8000 characters', body: { ...ANNA_CREDENTIALS, email: emailOf(8000) }, path: 'email' },
  ])('rejects $name with 400 VALIDATION_FAILED at that field and writes no row', async ({ body, path }) => {
    const response = await postJson('/auth/register', body);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([[path]]);
    expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
  });

  it('accepts an email of 254 characters (last valid length) and stores it', async () => {
    const email = emailOf(MAX_EMAIL_LENGTH);

    const response = await register({ ...ANNA_CREDENTIALS, email });

    expect(response.statusCode).toBe(201);
    expect(await prisma.user.findMany({ select: { email: true, name: true } })).toEqual([{ email, name: ANNA.name }]);
  });

  it('rejects a request without a body with 400 VALIDATION_FAILED', async () => {
    const response = await app.inject({ method: 'POST', url: '/auth/register' });

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
  });

  it('rejects text/plain with 415 and creates nothing', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: JSON.stringify(ANNA_CREDENTIALS),
      headers: { 'content-type': 'text/plain' },
    });

    expectProblem(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
  });

  it('answers 409 EMAIL_TAKEN for the same email in another case and keeps one user', async () => {
    await registerAnna();

    const response = await register({ ...ANNA_CREDENTIALS, email: 'ANNA@EXAMPLE.COM', name: 'Other' });

    expectProblem(response, 409, 'EMAIL_TAKEN');
    const users = await prisma.user.findMany({ select: { email: true, name: true } });
    expect(users).toEqual([{ email: EMAIL, name: ANNA.name }]);
    expect((await counts()).refreshTokens).toBe(1);
  });

  it('answers [201, 409] for two concurrent registrations of one email and keeps one user', async () => {
    const responses = await Promise.all([register(), register({ ...ANNA_CREDENTIALS, email: 'ANNA@example.com' })]);

    expect(responses.map((response) => response.statusCode).toSorted((a, b) => a - b)).toEqual([201, 409]);
    const conflict = responses.find((response) => response.statusCode === 409);
    expect(conflict).toBeDefined();
    expect(ProblemDetails.parse(conflict?.json()).code).toBe('EMAIL_TAKEN');
    expect(await counts()).toEqual({ users: 1, refreshTokens: 1 });
  });
});

/**
 * A clock the refresh-token INSERT cannot store: now + 30 days (5000-01-31 BC) is before the earliest timestamptz,
 * so PostgreSQL rejects the refresh_tokens row after the users row was inserted.
 */
const UNSTORABLE_NOW = new Date(Date.UTC(-5000, 0, 1));

describe('POST /auth/register: user and refresh token are written together', () => {
  it('answers 500 INTERNAL when the refresh-token insert fails and leaves no user and no token', async () => {
    // Arrange
    currentNow = UNSTORABLE_NOW;

    // Act
    const response = await register();

    // Assert
    expectProblem(response, 500, 'INTERNAL');
    expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
  });

  it('lets a retry with the same email succeed with 201 after the failed attempt (no orphan account)', async () => {
    // Arrange: the first attempt fails at the token insert
    currentNow = UNSTORABLE_NOW;
    expectProblem(await register(), 500, 'INTERNAL');
    currentNow = TEST_NOW;

    // Act
    const response = await register();

    // Assert
    expect(response.statusCode).toBe(201);
    const tokens = TokenResponse.parse(bodyOf(response));
    expect(tokens.refreshExpiresAt).toBe(FAMILY_EXPIRES_AT.toISOString());
    const users = await prisma.user.findMany({ select: { id: true, email: true, name: true } });
    expect(users).toEqual([{ id: expect.any(Number), email: EMAIL, name: ANNA.name }]);
    const [user] = users;
    expect(
      await prisma.refreshToken.findMany({
        select: { userId: true, tokenHash: true, expiresAt: true, revokedAt: true },
      }),
    ).toEqual([
      {
        userId: user?.id,
        tokenHash: expectedSha256Hex(tokens.refreshToken),
        expiresAt: FAMILY_EXPIRES_AT,
        revokedAt: null,
      },
    ]);
    await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW })).resolves.toBe(
      user?.id,
    );
  });

  it('lets the retried account log in with the password of the retry', async () => {
    // Arrange
    currentNow = UNSTORABLE_NOW;
    expectProblem(await register(), 500, 'INTERNAL');
    currentNow = TEST_NOW;
    tokensOf(await register());

    // Act
    const response = await login(EMAIL, TEST_PASSWORD);

    // Assert
    expect(response.statusCode).toBe(200);
    expect(await counts()).toEqual({ users: 1, refreshTokens: 2 });
  });

  it('leaves an existing account and its session untouched when another registration fails at the token insert', async () => {
    // Arrange
    await registerAnna();
    const usersBefore = await prisma.user.findMany({ orderBy: { id: 'asc' } });
    const tokensBefore = await refreshRows();
    currentNow = UNSTORABLE_NOW;

    // Act
    const response = await register({ email: BORIS.email, name: BORIS.name, password: TEST_PASSWORD });

    // Assert
    expectProblem(response, 500, 'INTERNAL');
    expect(await prisma.user.findMany({ orderBy: { id: 'asc' } })).toEqual(usersBefore);
    expect(await refreshRows()).toEqual(tokensBefore);
  });
});

/** "é" decomposed (NFD, 2 code units) and precomposed (NFC, 1 code unit). */
const ACUTE_NFD = 'é';
const ACUTE_NFC = 'é';

describe('auth routes: password length is counted after NFC normalization', () => {
  it.each([
    {
      registered: 'NFD (256 units)',
      registerWith: ACUTE_NFD.repeat(128),
      login: 'NFC (128 units)',
      loginWith: ACUTE_NFC.repeat(128),
    },
    {
      registered: 'NFC (128 units)',
      registerWith: ACUTE_NFC.repeat(128),
      login: 'NFD (256 units)',
      loginWith: ACUTE_NFD.repeat(128),
    },
    {
      registered: 'NFD (13 units)',
      registerWith: `${'p'.repeat(11)}${ACUTE_NFD}`,
      login: 'NFC (12 units)',
      loginWith: `${'p'.repeat(11)}${ACUTE_NFC}`,
    },
    {
      registered: 'NFC (12 units)',
      registerWith: `${'p'.repeat(11)}${ACUTE_NFC}`,
      login: 'NFD (13 units)',
      loginWith: `${'p'.repeat(11)}${ACUTE_NFD}`,
    },
  ])(
    'registers with the $registered spelling and logs in with the $login spelling',
    async ({ registerWith, loginWith }) => {
      // Arrange
      const registered = await register({ ...ANNA_CREDENTIALS, password: registerWith });
      expect(registered.statusCode).toBe(201);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { id: true } });

      // Act
      const response = await login(EMAIL, loginWith);

      // Assert
      expect(response.statusCode).toBe(200);
      const tokens = TokenResponse.parse(bodyOf(response));
      await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW })).resolves.toBe(
        user.id,
      );
      expect(await counts()).toEqual({ users: 1, refreshTokens: 2 });
    },
  );

  it.each([
    { name: '11 units in NFC (12 as sent, NFD)', password: `${'p'.repeat(10)}${ACUTE_NFD}` },
    { name: '129 units in NFC (130 as sent, NFD)', password: `${'p'.repeat(128)}${ACUTE_NFD}` },
  ])(
    'rejects registration with a password of $name with 400 VALIDATION_FAILED and creates nothing',
    async ({ password }) => {
      const response = await register({ ...ANNA_CREDENTIALS, password });

      const problem = expectProblem(response, 400, 'VALIDATION_FAILED');
      expect(JSON.stringify(problem.details)).toContain('"password"');
      expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
    },
  );

  it('rejects login with a password of 129 units in NFC (130 as sent, NFD) with 400 VALIDATION_FAILED', async () => {
    await registerAnna();
    const before = await counts();

    const response = await login(EMAIL, `${'p'.repeat(128)}${ACUTE_NFD}`);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(await counts()).toEqual(before);
  });
});

describe('POST /auth/login', () => {
  it('answers 200 with a TokenResponse for the registered user', async () => {
    await registerAnna();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { id: true } });

    const response = await login(EMAIL, TEST_PASSWORD);

    expect(response.statusCode).toBe(200);
    const tokens = TokenResponse.parse(bodyOf(response));
    await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW })).resolves.toBe(
      user.id,
    );
    expect((await counts()).refreshTokens).toBe(2);
  });

  it('normalizes the email before checking credentials', async () => {
    await registerAnna();

    const response = await login('  ANNA@Example.com ', TEST_PASSWORD);

    expect(response.statusCode).toBe(200);
    TokenResponse.parse(bodyOf(response));
  });

  it('answers identical 401 INVALID_CREDENTIALS bodies for a wrong password and an unknown email', async () => {
    await registerAnna();
    const before = await counts();

    const wrongPassword = await login(EMAIL, 'wrong password!!');
    const unknownEmail = await login('nobody@example.com', TEST_PASSWORD);

    expectProblem(wrongPassword, 401, 'INVALID_CREDENTIALS');
    expectProblem(unknownEmail, 401, 'INVALID_CREDENTIALS');
    expect(withoutRequestId(wrongPassword)).toEqual(withoutRequestId(unknownEmail));
    expect(wrongPassword.headers['www-authenticate']).toBeUndefined();
    expect(await counts()).toEqual(before);
  });

  it('accepts a password of 128 characters (last valid length) as a normal credentials check', async () => {
    const response = await login(EMAIL, 'p'.repeat(128));

    expectProblem(response, 401, 'INVALID_CREDENTIALS');
  });

  // Register accepted these before the plain-text and length rules: such accounts exist and must still log in. The
  // user is stored through core's registerUser (the real argon2 hashing), bypassing today's register contract.
  it.each([
    { name: 'a password with a tab', email: EMAIL, password: `${TEST_PASSWORD}\tx` },
    { name: 'a password with a trailing line feed', email: EMAIL, password: `${TEST_PASSWORD}\n` },
    { name: 'a password with a lone surrogate', email: EMAIL, password: `${TEST_PASSWORD}${LONE_SURROGATE}` },
    { name: 'an email of 300 characters', email: emailOf(300), password: TEST_PASSWORD },
  ])(
    'lets an account registered under the old rules with $name log in: 200 and a new refresh token',
    async ({ email, password }) => {
      // Arrange
      const user = await registerUser({ prisma }, { email, name: ANNA.name, password });
      const before = await counts();

      // Act
      const response = await login(email, password);

      // Assert
      expect(response.statusCode).toBe(200);
      const tokens = TokenResponse.parse(bodyOf(response));
      await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW })).resolves.toBe(
        user.id,
      );
      expect(await counts()).toEqual({ users: before.users, refreshTokens: before.refreshTokens + 1 });
    },
  );

  it('answers 401 INVALID_CREDENTIALS (not 500) for an unknown email of 8000 characters: it is only looked up', async () => {
    await registerAnna();
    const before = await counts();

    const response = await login(emailOf(8000), TEST_PASSWORD);

    expectProblem(response, 401, 'INVALID_CREDENTIALS');
    expect(await counts()).toEqual(before);
  });

  it('rejects an email with U+0000 with 400 VALIDATION_FAILED at email (not a valid address) and writes nothing', async () => {
    await registerAnna();
    const before = await counts();

    const response = await login(`an${NUL}na@example.com`, TEST_PASSWORD);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(issuePaths(response)).toEqual([['email']]);
    expect(await counts()).toEqual(before);
  });

  it.each([
    { name: 'empty password', password: '' },
    { name: 'password of 129 characters', password: 'p'.repeat(129) },
  ])('rejects $name with 400 VALIDATION_FAILED', async ({ password }) => {
    await registerAnna();
    const before = await counts();

    const response = await login(EMAIL, password);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(await counts()).toEqual(before);
  });
});

describe('POST /auth/refresh', () => {
  it('rotates the token: 200, old row revoked and linked to the new one, same family and expiry', async () => {
    const first = await registerAnna();
    currentNow = new Date(TEST_NOW.getTime() + MS_PER_DAY);

    const response = await refresh(first.refreshToken);

    expect(response.statusCode).toBe(200);
    const second = TokenResponse.parse(bodyOf(response));
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.refreshExpiresAt).toBe(first.refreshExpiresAt);
    expect(second.refreshExpiresAt).toBe(FAMILY_EXPIRES_AT.toISOString());
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { id: true } });
    await expect(verifyAccessToken(TEST_JWT_SECRET, { token: second.accessToken, now: currentNow })).resolves.toBe(
      user.id,
    );
    const [oldRow, newRow] = await refreshRows();
    expect(oldRow?.tokenHash).toBe(expectedSha256Hex(first.refreshToken));
    expect(newRow?.tokenHash).toBe(expectedSha256Hex(second.refreshToken));
    expect(oldRow?.revokedAt).toEqual(currentNow);
    expect(oldRow?.replacedById).toBe(newRow?.id);
    expect(newRow?.familyId).toBe(oldRow?.familyId);
    expect(newRow?.revokedAt).toBeNull();
    expect(newRow?.expiresAt).toEqual(FAMILY_EXPIRES_AT);
    expect(await prisma.refreshToken.count()).toBe(2);
  });

  it('answers 401 REFRESH_TOKEN_REUSED for a replayed token and then revokes the whole family', async () => {
    const first = await registerAnna();
    const second = tokensOf(await refresh(first.refreshToken));

    const replay = await refresh(first.refreshToken);
    const newestAfterReplay = await refresh(second.refreshToken);

    expectProblem(replay, 401, 'REFRESH_TOKEN_REUSED');
    expectProblem(newestAfterReplay, 401, 'INVALID_REFRESH_TOKEN');
    await expectRotatedFamilyRevoked(first.refreshToken, second.refreshToken);
  });

  it('answers 401 INVALID_REFRESH_TOKEN for an unknown token and changes nothing', async () => {
    await registerAnna();
    const before = await refreshRows();

    const response = await refresh('unknown-token');

    expectProblem(response, 401, 'INVALID_REFRESH_TOKEN');
    expect(await refreshRows()).toEqual(before);
  });

  it('rejects a token exactly at the family expiry', async () => {
    const tokens = await registerAnna();
    currentNow = FAMILY_EXPIRES_AT;

    const response = await refresh(tokens.refreshToken);

    expectProblem(response, 401, 'INVALID_REFRESH_TOKEN');
    expect(await prisma.refreshToken.count()).toBe(1);
  });

  it('accepts a token 1 ms before the family expiry', async () => {
    const tokens = await registerAnna();
    currentNow = new Date(FAMILY_EXPIRES_AT.getTime() - 1);

    const response = await refresh(tokens.refreshToken);

    expect(response.statusCode).toBe(200);
    expect(TokenResponse.parse(bodyOf(response)).refreshExpiresAt).toBe(FAMILY_EXPIRES_AT.toISOString());
  });

  it('answers 401 INVALID_REFRESH_TOKEN when the user was deleted', async () => {
    const tokens = await registerAnna();
    await prisma.user.deleteMany({ where: { email: EMAIL } });

    const response = await refresh(tokens.refreshToken);

    expectProblem(response, 401, 'INVALID_REFRESH_TOKEN');
    expect(await counts()).toEqual({ users: 0, refreshTokens: 0 });
  });

  it('treats a 512-character token as an unknown token (401)', async () => {
    const response = await refresh('t'.repeat(512));

    expectProblem(response, 401, 'INVALID_REFRESH_TOKEN');
  });

  it.each([
    { name: 'empty token', token: '' },
    { name: 'token of 513 characters', token: 't'.repeat(513) },
  ])('rejects $name with 400 VALIDATION_FAILED', async ({ token }) => {
    await registerAnna();
    const before = await refreshRows();

    const response = await refresh(token);

    expectProblem(response, 400, 'VALIDATION_FAILED');
    expect(await refreshRows()).toEqual(before);
  });

  it('lets exactly one of two concurrent refreshes win; the other is REFRESH_TOKEN_REUSED', async () => {
    const tokens = await registerAnna();

    const responses = await Promise.all([refresh(tokens.refreshToken), refresh(tokens.refreshToken)]);

    expect(responses.map((response) => response.statusCode).toSorted((a, b) => a - b)).toEqual([200, 401]);
    const rejected = responses.find((response) => response.statusCode === 401);
    expect(rejected).toBeDefined();
    expect(ProblemDetails.parse(rejected?.json()).code).toBe('REFRESH_TOKEN_REUSED');
    const winner = responses.find((response) => response.statusCode === 200);
    expect(winner).toBeDefined();
    const newToken = TokenResponse.parse(winner?.json()).refreshToken;
    await expectRotatedFamilyRevoked(tokens.refreshToken, newToken);
    expectProblem(await refresh(newToken), 401, 'INVALID_REFRESH_TOKEN');
  });

  it('leaves another login family untouched when a replayed token revokes its own family', async () => {
    const familyA = await registerAnna();
    const familyB = tokensOf(await login(EMAIL, TEST_PASSWORD));
    tokensOf(await refresh(familyA.refreshToken));

    expectProblem(await refresh(familyA.refreshToken), 401, 'REFRESH_TOKEN_REUSED');

    const survivor = await refresh(familyB.refreshToken);
    expect(survivor.statusCode).toBe(200);
    TokenResponse.parse(bodyOf(survivor));
  });
});

describe('POST /auth/logout', () => {
  it('answers 204 with an empty body, then the token no longer refreshes', async () => {
    const tokens = await registerAnna();

    const response = await logout(tokens.refreshToken);

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expectProblem(await refresh(tokens.refreshToken), 401, 'INVALID_REFRESH_TOKEN');
    const rows = await refreshRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).toEqual(TEST_NOW);
  });

  it('answers 204 for an unknown token and leaves the database unchanged', async () => {
    await registerAnna();
    const before = await refreshRows();

    const response = await logout('unknown-token');

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(await refreshRows()).toEqual(before);
  });

  it('answers 204 again when logging out twice', async () => {
    const tokens = await registerAnna();
    await logout(tokens.refreshToken);
    const before = await refreshRows();

    const response = await logout(tokens.refreshToken);

    expect(response.statusCode).toBe(204);
    expect(await refreshRows()).toEqual(before);
  });

  it('leaves another login family untouched when one family logs out', async () => {
    const familyA = await registerAnna();
    const familyB = tokensOf(await login(EMAIL, TEST_PASSWORD));

    expect((await logout(familyA.refreshToken)).statusCode).toBe(204);

    expect((await refresh(familyB.refreshToken)).statusCode).toBe(200);
    expectProblem(await refresh(familyA.refreshToken), 401, 'INVALID_REFRESH_TOKEN');
  });

  it('revokes the whole family when logging out with an already rotated token', async () => {
    const first = await registerAnna();
    const second = tokensOf(await refresh(first.refreshToken));

    const response = await logout(first.refreshToken);

    expect(response.statusCode).toBe(204);
    expectProblem(await refresh(second.refreshToken), 401, 'INVALID_REFRESH_TOKEN');
  });

  it.each([
    { name: 'empty token', token: '' },
    { name: 'token of 513 characters', token: 't'.repeat(513) },
  ])('rejects $name with 400 VALIDATION_FAILED', async ({ token }) => {
    const response = await logout(token);

    expectProblem(response, 400, 'VALIDATION_FAILED');
  });

  it('does not invalidate an issued access token (stateless, valid until exp)', async () => {
    const tokens = await registerAnna();
    await logout(tokens.refreshToken);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL }, select: { id: true } });

    const userId = await verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW });

    expect(userId).toBe(user.id);
  });
});

describe('auth routes: log redaction', () => {
  it('never writes the password, refresh tokens or access tokens to the log', async () => {
    const registered = await registerAnna();
    const loggedIn = tokensOf(await login(EMAIL, TEST_PASSWORD));
    const refreshed = tokensOf(await refresh(registered.refreshToken));
    await logout(loggedIn.refreshToken);
    const rejectedRegistration = await register({
      ...ANNA_CREDENTIALS,
      email: 'bob@example.com',
      password: REJECTED_PASSWORD,
    });
    expectProblem(rejectedRegistration, 400, 'VALIDATION_FAILED');
    const secrets = [
      TEST_PASSWORD,
      REJECTED_PASSWORD,
      ...[registered, loggedIn, refreshed].flatMap((tokens) => [tokens.accessToken, tokens.refreshToken]),
    ];

    const logText = rawLines.join('');

    expect(logText).toContain('/auth/register');
    for (const secret of secrets) {
      expect(logText).not.toContain(secret);
    }
  });
});
