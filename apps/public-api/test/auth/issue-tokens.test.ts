import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { InvalidCredentialsError, REFRESH_TOKEN_TTL_MS } from '@orders/business-logic';
import { TokenResponse } from '@orders/contracts';
import { Prisma } from '@orders/database';
import { captureRejection, toDbErrorInfo, truncateAll } from '@orders/database/testing';
import { verifyAccessToken } from '../../src/auth/access-token.ts';
import { issueTokens } from '../../src/auth/issue-tokens.ts';
import type { AppDeps } from '../../src/app.ts';
import { buildTestApp, TEST_JWT_SECRET, TEST_NOW } from '../support/build-test-app.ts';

const MAX_INT4 = 2_147_483_647;
const ACCESS_TTL_SECONDS = 900;

const testApp = buildTestApp();
const deps: AppDeps = {
  prisma: testApp.prisma,
  logger: testApp.app.log,
  redis: testApp.redis,
  jwtSecret: TEST_JWT_SECRET,
  now: () => TEST_NOW,
};

async function createUser(): Promise<number> {
  const user = await testApp.prisma.user.create({
    data: { email: 'anna@example.com', name: 'Anna', passwordHash: 'not-a-real-hash' },
    select: { id: true },
  });
  return user.id;
}

beforeEach(async () => {
  await truncateAll();
  await testApp.flushRedis();
});

afterAll(async () => {
  await testApp.close();
});

describe('issueTokens: success', () => {
  it('returns a full TokenResponse for an existing user and stores one refresh token', async () => {
    const userId = await createUser();

    const tokens = await issueTokens(deps, userId);

    expect(TokenResponse.parse(tokens)).toEqual(tokens);
    expect(tokens.tokenType).toBe('Bearer');
    expect(tokens.expiresIn).toBe(ACCESS_TTL_SECONDS);
    expect(tokens.refreshExpiresAt).toBe(new Date(TEST_NOW.getTime() + REFRESH_TOKEN_TTL_MS).toISOString());
    await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: TEST_NOW })).resolves.toBe(userId);
    const rows = await testApp.prisma.refreshToken.findMany({
      select: { userId: true, expiresAt: true, revokedAt: true, replacedById: true },
    });
    expect(rows).toEqual([
      {
        userId,
        expiresAt: new Date(TEST_NOW.getTime() + REFRESH_TOKEN_TTL_MS),
        revokedAt: null,
        replacedById: null,
      },
    ]);
  });

  it('uses deps.now for both token lifetimes', async () => {
    const userId = await createUser();
    const later = new Date('2027-03-01T00:00:00.000Z');

    const tokens = await issueTokens({ ...deps, now: () => later }, userId);

    expect(tokens.refreshExpiresAt).toBe(new Date(later.getTime() + REFRESH_TOKEN_TTL_MS).toISOString());
    await expect(verifyAccessToken(TEST_JWT_SECRET, { token: tokens.accessToken, now: later })).resolves.toBe(userId);
  });
});

describe('issueTokens: user deleted before issuing (P2003)', () => {
  it('turns a missing user into InvalidCredentialsError and writes no refresh token', async () => {
    const userId = await createUser();
    await testApp.prisma.user.delete({ where: { id: userId } });

    const error = await captureRejection(issueTokens(deps, userId));

    expect(error).toBeInstanceOf(InvalidCredentialsError);
    expect(await testApp.prisma.refreshToken.count()).toBe(0);
  });

  it('treats the largest int4 id the same way', async () => {
    const error = await captureRejection(issueTokens(deps, MAX_INT4));

    expect(error).toBeInstanceOf(InvalidCredentialsError);
    expect(await testApp.prisma.refreshToken.count()).toBe(0);
  });

  it('does not convert other database errors (id above int4 is not a P2003)', async () => {
    const error = await captureRejection(issueTokens(deps, MAX_INT4 + 1));

    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(error).not.toBeInstanceOf(InvalidCredentialsError);
    expect(toDbErrorInfo(error).prismaCode).toBe('P2020');
    expect(await testApp.prisma.refreshToken.count()).toBe(0);
  });
});
