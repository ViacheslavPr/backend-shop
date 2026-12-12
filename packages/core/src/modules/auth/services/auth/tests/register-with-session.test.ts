import { createHash } from 'node:crypto';
import { verify as argon2Verify } from '@node-rs/argon2';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { captureRejection, testPrisma, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import {
  EmailTakenError,
  issueRefreshToken,
  registerUser,
  registerUserWithSession,
  rotateRefreshToken,
  verifyCredentials,
} from '../../../../../index.ts';
import { UUID_PATTERN, raceBehindUncommittedUser, rejectionReason } from '../../../../../testing/domain-helpers/index.ts';

const deps = { prisma: testPrisma };

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const ANNA = { email: 'anna@example.com', name: 'Anna', password: 'anna-secret-password-1' } as const;
const BORIS = { email: 'boris@example.com', name: 'Boris', password: 'boris-secret-password-2' } as const;

/** 30 days, copied from the plan: the family expiry is login time + REFRESH_TOKEN_TTL_MS. */
const TTL_MS = 2_592_000_000;
const T0 = new Date('2026-03-01T12:00:00.000Z');
const T0_EXPIRES_AT = new Date(T0.getTime() + TTL_MS);

/**
 * A `now` the refresh-token INSERT cannot store: its expiry (now + 30 days = 5000-01-31 BC) lies before the earliest
 * timestamptz PostgreSQL accepts, so the server itself rejects the refresh_tokens row (observed: SQLSTATE 22009 with
 * Prisma 7.10 + adapter-pg). users has no column derived from `now`, so the user INSERT before it succeeds — only the
 * transaction can take it back.
 */
const UNSTORABLE_NOW = new Date(Date.UTC(-5000, 0, 1));
const UNSTORABLE_EXPIRY_REJECTED = {
  prismaCode: 'P2039',
  kind: 'postgres',
  pgCode: '22009',
  constraint: undefined,
  pgMessage: 'time zone displacement out of range: "-5000-01-31 00:00:00"',
} as const;

/** 32 random bytes as base64url without padding = 43 characters of [A-Za-z0-9_-]. */
const RAW_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** PHC string of argon2id. */
const ARGON2ID_PHC = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

const sha256Hex = (raw: string): string => createHash('sha256').update(raw).digest('hex');

interface UserRow {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly createdAt: Date;
}

interface TokenRow {
  readonly id: string;
  readonly userId: number;
  readonly familyId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedById: string | null;
}

async function userRows(): Promise<UserRow[]> {
  return testPrisma.user.findMany({ orderBy: { id: 'asc' } });
}

async function tokenRows(): Promise<TokenRow[]> {
  return testPrisma.refreshToken.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
}

/** Tables registration must never touch. */
async function otherTables(): Promise<{ readonly orders: number; readonly outbox: number }> {
  return { orders: await testPrisma.order.count(), outbox: await testPrisma.outboxEvent.count() };
}

function expectEmailTaken(error: unknown): void {
  expect(error).toBeInstanceOf(EmailTakenError);
  expect(error).toMatchObject({ name: 'EmailTakenError', code: 'EMAIL_TAKEN', message: 'Email is already taken' });
}

describe('registerUserWithSession: success', () => {
  it('writes one user and one active refresh token of a new family, and returns the user id, raw token and expiry', async () => {
    // Act
    const session = await registerUserWithSession(deps, ANNA, T0);

    // Assert: the result
    expect(session).toEqual({ userId: expect.any(Number), refreshToken: expect.stringMatching(RAW_TOKEN), expiresAt: T0_EXPIRES_AT });
    // Assert: the users row
    const users = await userRows();
    expect(users).toEqual([
      { id: session.userId, email: ANNA.email, name: ANNA.name, passwordHash: expect.stringMatching(ARGON2ID_PHC), createdAt: expect.any(Date) },
    ]);
    expect(await argon2Verify(users[0]?.passwordHash ?? '', ANNA.password)).toBe(true);
    // Assert: the refresh_tokens row stores only the hash, belongs to the user, expires at now + 30 days
    expect(await tokenRows()).toEqual([
      {
        id: expect.stringMatching(UUID_PATTERN),
        userId: session.userId,
        familyId: expect.stringMatching(UUID_PATTERN),
        tokenHash: sha256Hex(session.refreshToken),
        expiresAt: T0_EXPIRES_AT,
        createdAt: expect.any(Date),
        revokedAt: null,
        replacedById: null,
      },
    ]);
    expect(await otherTables()).toEqual({ orders: 0, outbox: 0 });
  });

  it('stores credentials that log in with the registered password', async () => {
    // Arrange
    const session = await registerUserWithSession(deps, ANNA, T0);

    // Act
    const result = await verifyCredentials(deps, { email: ANNA.email, password: ANNA.password });

    // Assert
    expect(result).toEqual({ userId: session.userId });
  });

  it('starts a family like login does: the token rotates within its family and keeps the family expiry', async () => {
    // Arrange
    const session = await registerUserWithSession(deps, ANNA, T0);
    const [registered] = await tokenRows();
    const later = new Date(T0.getTime() + 60_000);

    // Act
    const rotated = await rotateRefreshToken(deps, { refreshToken: session.refreshToken, now: later });

    // Assert
    expect(rotated).toEqual({ userId: session.userId, refreshToken: expect.stringMatching(RAW_TOKEN), expiresAt: T0_EXPIRES_AT });
    const rows = await tokenRows();
    const replacement = rows.find((row) => row.tokenHash === sha256Hex(rotated.refreshToken));
    expect(rows).toEqual([
      { ...registered, revokedAt: later, replacedById: replacement?.id },
      {
        id: replacement?.id,
        userId: session.userId,
        familyId: registered?.familyId,
        tokenHash: sha256Hex(rotated.refreshToken),
        expiresAt: T0_EXPIRES_AT,
        createdAt: expect.any(Date),
        revokedAt: null,
        replacedById: null,
      },
    ]);
  });

  it('gives the registration session and a later login session different families', async () => {
    // Arrange
    const session = await registerUserWithSession(deps, ANNA, T0);

    // Act
    await issueRefreshToken(deps, { userId: session.userId, now: T0 });

    // Assert
    const rows = await tokenRows();
    expect(rows.map(({ userId, expiresAt }) => ({ userId, expiresAt }))).toEqual([
      { userId: session.userId, expiresAt: T0_EXPIRES_AT },
      { userId: session.userId, expiresAt: T0_EXPIRES_AT },
    ]);
    expect(rows[0]?.familyId).toMatch(UUID_PATTERN);
    expect(rows[1]?.familyId).toMatch(UUID_PATTERN);
    expect(rows[1]?.familyId).not.toBe(rows[0]?.familyId);
  });

  it('registers two users with two separate families and tokens', async () => {
    // Act
    const anna = await registerUserWithSession(deps, ANNA, T0);
    const boris = await registerUserWithSession(deps, BORIS, T0);

    // Assert
    expect(boris.userId).not.toBe(anna.userId);
    expect(boris.refreshToken).not.toBe(anna.refreshToken);
    expect((await userRows()).map(({ id, email }) => ({ id, email }))).toEqual([
      { id: anna.userId, email: ANNA.email },
      { id: boris.userId, email: BORIS.email },
    ]);
    const rows = await tokenRows();
    expect(rows.map(({ userId, tokenHash }) => ({ userId, tokenHash }))).toEqual([
      { userId: anna.userId, tokenHash: sha256Hex(anna.refreshToken) },
      { userId: boris.userId, tokenHash: sha256Hex(boris.refreshToken) },
    ]);
    expect(rows[0]?.familyId).not.toBe(rows[1]?.familyId);
  });
});

describe('registerUserWithSession: email taken', () => {
  it('rejects a registered email with EmailTakenError and writes no user and no token', async () => {
    // Arrange: Anna already has an account and a session
    await registerUserWithSession(deps, ANNA, T0);
    const usersBefore = await userRows();
    const tokensBefore = await tokenRows();

    // Act
    const error = await captureRejection(
      registerUserWithSession(deps, { email: ANNA.email, name: 'Impostor', password: 'impostor-password-1' }, T0),
    );

    // Assert
    expectEmailTaken(error);
    expect(await userRows()).toEqual(usersBefore);
    expect(await tokenRows()).toEqual(tokensBefore);
  });

  it('rejects an email taken by a user without any session (registerUser) and writes no token', async () => {
    // Arrange
    await registerUser(deps, ANNA);
    const usersBefore = await userRows();

    // Act
    const error = await captureRejection(registerUserWithSession(deps, ANNA, T0));

    // Assert
    expectEmailTaken(error);
    expect(await userRows()).toEqual(usersBefore);
    expect(await tokenRows()).toEqual([]);
  });

  it('maps losing the unique-email race (row committed by a concurrent registration) to EmailTakenError', async () => {
    // Arrange: a concurrent registration of the same email holds an uncommitted INSERT
    const winner = { email: ANNA.email, name: 'Winner', passwordHash: '!legacy-no-password' } as const;

    // Act: registerUserWithSession's INSERT waits on the unique index until the winner commits
    const [result] = await raceBehindUncommittedUser(winner, 1, () => [registerUserWithSession(deps, ANNA, T0)]);

    // Assert: a domain error, not a raw P2002; only the winner's row, no token
    expectEmailTaken(rejectionReason(result));
    expect((await userRows()).map(({ email, name, passwordHash }) => ({ email, name, passwordHash }))).toEqual([winner]);
    expect(await tokenRows()).toEqual([]);
  });
});

describe('registerUserWithSession: atomicity (user and refresh token in one transaction)', () => {
  it('leaves no user behind when PostgreSQL rejects the refresh-token row', async () => {
    // Act
    const error = await captureRejection(registerUserWithSession(deps, ANNA, UNSTORABLE_NOW));

    // Assert: the failure is the token's expires_at (now + 30 days) and the user INSERT was rolled back with it
    expect(toDbErrorInfo(error)).toEqual(UNSTORABLE_EXPIRY_REJECTED);
    expect(await userRows()).toEqual([]);
    expect(await tokenRows()).toEqual([]);
    expect(await otherTables()).toEqual({ orders: 0, outbox: 0 });
  });

  it('keeps other users and their sessions untouched when one registration rolls back', async () => {
    // Arrange
    await registerUserWithSession(deps, BORIS, T0);
    const usersBefore = await userRows();
    const tokensBefore = await tokenRows();

    // Act
    const error = await captureRejection(registerUserWithSession(deps, ANNA, UNSTORABLE_NOW));

    // Assert
    expect(toDbErrorInfo(error)).toEqual(UNSTORABLE_EXPIRY_REJECTED);
    expect(await userRows()).toEqual(usersBefore);
    expect(await tokenRows()).toEqual(tokensBefore);
  });

  it('lets the same email register after a rolled-back attempt (no orphan account)', async () => {
    // Arrange
    await captureRejection(registerUserWithSession(deps, ANNA, UNSTORABLE_NOW));

    // Act
    const session = await registerUserWithSession(deps, ANNA, T0);

    // Assert
    expect((await userRows()).map(({ id, email, name }) => ({ id, email, name }))).toEqual([
      { id: session.userId, email: ANNA.email, name: ANNA.name },
    ]);
    expect((await tokenRows()).map(({ userId, tokenHash, expiresAt }) => ({ userId, tokenHash, expiresAt }))).toEqual([
      { userId: session.userId, tokenHash: sha256Hex(session.refreshToken), expiresAt: T0_EXPIRES_AT },
    ]);
  });

  // Calibration of the failure injection: without a shared transaction the same `now` DOES leave a user behind,
  // so the "no user" assertions above can only pass because of the transaction, not because nothing was written.
  it('calibration: the two-step path (registerUser + issueRefreshToken) leaves an orphan user on the same failure', async () => {
    // Act: registerUser commits on its own, then issuing the token fails exactly as above
    const user = await registerUser(deps, ANNA);
    const error = await captureRejection(issueRefreshToken(deps, { userId: user.id, now: UNSTORABLE_NOW }));

    // Assert: same DB rejection, but the user row stays — the failure mode registerUserWithSession must not have
    expect(toDbErrorInfo(error)).toEqual(UNSTORABLE_EXPIRY_REJECTED);
    expect((await userRows()).map(({ email }) => email)).toEqual([ANNA.email]);
    expect(await tokenRows()).toEqual([]);
  });
});
