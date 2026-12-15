import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { RefreshRequest } from '@orders/contracts';
import {
  RAW_REFRESH_TOKEN,
  UUID_V4,
  expectedSha256Hex,
  rejectionOf,
  testPrisma,
  testServiceDeps,
  toDbErrorInfo,
  truncateAll,
} from '@orders/core/testing';
import { ANNA, BORIS, insertUser } from '../../../../testing/users/index.ts';
import { REFRESH_TOKEN_BYTES } from '../../index.ts';
import {
  InvalidRefreshTokenError,
  MS_PER_DAY,
  MS_PER_SECOND,
  REFRESH_TOKEN_TTL_MS,
  RefreshTokenReusedError,
  issueRefreshToken,
  revokeRefreshToken,
  rotateRefreshToken,
} from '../../../../index.ts';
import { withFailingTrigger } from '../../../../testing/domain-helpers/index.ts';
import { fulfilled, rejectionReason, rejections } from '../../../../testing/settlements/index.ts';
import { queueBehindRefreshTokenLock, raceBehindRefreshTokenLock } from '../../../../testing/lock-races/index.ts';
import type { RefreshTokenRow } from '../../../../testing/types.ts';

const deps = testServiceDeps;

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

/** Login moment of every family in these tests; time is always passed as `now`, never mocked. */
const T0 = new Date('2026-03-01T12:00:00.000Z');
const at = (offsetMs: number): Date => new Date(T0.getTime() + offsetMs);
const FAMILY_EXPIRES_AT = at(REFRESH_TOKEN_TTL_MS);

/** The stored token hash: SHA-256 as 64 lower-case hex characters. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Every refresh_tokens row (all columns), ordered by id. */
async function tokenRows(): Promise<RefreshTokenRow[]> {
  return testPrisma.refreshToken.findMany({ orderBy: { id: 'asc' } });
}

/** The single row stored for raw token `raw` (looked up by its SHA-256); missing row fails the test. */
async function rowOf(raw: string): Promise<RefreshTokenRow> {
  return testPrisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: expectedSha256Hex(raw) } });
}

/** `rows` with the given ids replaced by `changes` applied, other rows as they are; result ordered by id. */
function withChanges(
  rows: readonly RefreshTokenRow[],
  changes: Readonly<Record<string, Partial<RefreshTokenRow>>>,
): RefreshTokenRow[] {
  return rows.map((row) => ({ ...row, ...changes[row.id] }));
}

/** The database server's wall clock (clock_timestamp()), so time windows compare against the same clock as now(). */
async function dbClock(): Promise<Date> {
  const rows = await testPrisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  const [row] = rows;
  if (row === undefined) {
    throw new Error('clock_timestamp() returned no row');
  }
  return row.now;
}

function expectInvalid(error: unknown): void {
  expect(error).toBeInstanceOf(InvalidRefreshTokenError);
  expect(error).toMatchObject({
    name: 'InvalidRefreshTokenError',
    code: 'INVALID_REFRESH_TOKEN',
    message: 'Refresh token is invalid',
  });
}

function expectReused(error: unknown): void {
  expect(error).toBeInstanceOf(RefreshTokenReusedError);
  expect(error).toMatchObject({
    name: 'RefreshTokenReusedError',
    code: 'REFRESH_TOKEN_REUSED',
    message: 'Refresh token was already used',
  });
}

describe('REFRESH_TOKEN_BYTES', () => {
  it('is 32 random bytes (256 bits), issued as 43 characters of unpadded base64url', () => {
    expect(REFRESH_TOKEN_BYTES).toBe(32);
    expect(randomBytes(REFRESH_TOKEN_BYTES).toString('base64url')).toMatch(RAW_REFRESH_TOKEN);
    expect('a'.repeat(43)).toMatch(RAW_REFRESH_TOKEN);
    expect('a'.repeat(42)).not.toMatch(RAW_REFRESH_TOKEN);
    expect('a'.repeat(44)).not.toMatch(RAW_REFRESH_TOKEN);
  });
});

describe('REFRESH_TOKEN_TTL_MS', () => {
  it('is 30 days in milliseconds', () => {
    expect(REFRESH_TOKEN_TTL_MS).toBe(2_592_000_000);
    expect(REFRESH_TOKEN_TTL_MS).toBe(30 * MS_PER_DAY);
  });
});

describe('issueRefreshToken', () => {
  it('returns a 43-char base64url token of 32 bytes expiring 30 days after now', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);

    // Act
    const issued = await issueRefreshToken(deps, { userId, now: T0 });

    // Assert
    expect(issued).toEqual({ refreshToken: expect.stringMatching(RAW_REFRESH_TOKEN), expiresAt: FAMILY_EXPIRES_AT });
    expect(Buffer.from(issued.refreshToken, 'base64url')).toHaveLength(32);
    expect(RefreshRequest.parse({ refreshToken: issued.refreshToken })).toEqual({ refreshToken: issued.refreshToken });
  });

  it('stores one active row with a new family and only the SHA-256 hex of the token', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);

    // Act
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });

    // Assert: the row is found by sha256(raw) and by nothing derived from the raw token itself
    const rows = await tokenRows();
    expect(rows).toEqual([
      {
        id: expect.stringMatching(UUID_V4),
        userId,
        familyId: expect.stringMatching(UUID_V4),
        tokenHash: expectedSha256Hex(refreshToken),
        expiresAt: FAMILY_EXPIRES_AT,
        createdAt: expect.any(Date),
        revokedAt: null,
        replacedById: null,
      },
    ]);
    expect(rows[0]?.tokenHash).toMatch(SHA256_HEX);
    expect(rows[0]?.familyId).not.toBe(rows[0]?.id);
    expect(await testPrisma.refreshToken.count({ where: { tokenHash: refreshToken } })).toBe(0);
    const containingRaw = await testPrisma.$queryRaw<{ found: number }[]>`
      SELECT count(*)::int AS found FROM refresh_tokens r WHERE strpos(row_to_json(r)::text, ${refreshToken}) > 0`;
    expect(containingRaw).toEqual([{ found: 0 }]);
  });

  it('gives every login its own token and family, also for the same user', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);

    // Act
    const first = await issueRefreshToken(deps, { userId, now: T0 });
    const second = await issueRefreshToken(deps, { userId, now: T0 });

    // Assert
    expect(second.refreshToken).not.toBe(first.refreshToken);
    const [firstRow, secondRow] = [await rowOf(first.refreshToken), await rowOf(second.refreshToken)];
    expect(secondRow.familyId).not.toBe(firstRow.familyId);
    expect(await testPrisma.refreshToken.count()).toBe(2);
  });
});

describe('issueRefreshToken for a nonexistent user', () => {
  it('rejects with the refresh_tokens_user_id_fkey violation and writes no row', async () => {
    // Arrange: a real user exists, the id passed is one past it
    const userId = await insertUser(ANNA.email, ANNA.email);
    const missingUserId = userId + 1;

    // Act
    const error = await rejectionOf(issueRefreshToken(deps, { userId: missingUserId, now: T0 }));

    // Assert
    expect(toDbErrorInfo(error)).toEqual({
      prismaCode: 'P2003',
      kind: 'ForeignKeyConstraintViolation',
      pgCode: '23503',
      constraint: 'refresh_tokens_user_id_fkey',
      pgMessage:
        'insert or update on table "refresh_tokens" violates foreign key constraint "refresh_tokens_user_id_fkey"',
    });
    expect(await tokenRows()).toEqual([]);
  });
});

describe('rotateRefreshToken', () => {
  it('revokes the presented token, links it to a new token of the same family with the same expires_at', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: oldToken } = await issueRefreshToken(deps, { userId, now: T0 });
    const oldRow = await rowOf(oldToken);
    const now = at(MS_PER_DAY);

    // Act
    const calledAt = await dbClock();
    const rotated = await rotateRefreshToken(deps, { refreshToken: oldToken, now });
    const returnedAt = await dbClock();

    // Assert
    expect(rotated).toEqual({
      userId,
      refreshToken: expect.stringMatching(RAW_REFRESH_TOKEN),
      expiresAt: FAMILY_EXPIRES_AT,
    });
    expect(rotated.refreshToken).not.toBe(oldToken);
    const newRow = await rowOf(rotated.refreshToken);
    expect(newRow).toEqual({
      id: expect.stringMatching(UUID_V4),
      userId,
      familyId: oldRow.familyId,
      tokenHash: expectedSha256Hex(rotated.refreshToken),
      expiresAt: FAMILY_EXPIRES_AT,
      createdAt: expect.any(Date),
      revokedAt: null,
      replacedById: null,
    });
    // created_at is the real insertion time (DB clock), not the business `now` passed in
    expect(newRow.createdAt.getTime()).toBeGreaterThanOrEqual(calledAt.getTime());
    expect(newRow.createdAt.getTime()).toBeLessThanOrEqual(returnedAt.getTime());
    expect(await rowOf(oldToken)).toEqual({ ...oldRow, revokedAt: now, replacedById: newRow.id });
    expect(await testPrisma.refreshToken.count()).toBe(2);
  });

  it("returns the userId of the token owner and leaves other users' tokens untouched", async () => {
    // Arrange
    const annaId = await insertUser(ANNA.email, ANNA.email);
    const borisId = await insertUser(BORIS.email, BORIS.email);
    await issueRefreshToken(deps, { userId: annaId, now: T0 });
    const { refreshToken } = await issueRefreshToken(deps, { userId: borisId, now: T0 });
    const annaRows = await testPrisma.refreshToken.findMany({ where: { userId: annaId } });

    // Act
    const rotated = await rotateRefreshToken(deps, { refreshToken, now: at(MS_PER_DAY) });

    // Assert
    expect(rotated.userId).toBe(borisId);
    expect(await testPrisma.refreshToken.findMany({ where: { userId: annaId } })).toEqual(annaRows);
  });

  it('keeps the absolute family lifetime: a chain of rotations never moves expires_at past login + 30 days', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });

    // Act: rotate on day 10, day 20 and 1 ms before the family expires
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(10 * MS_PER_DAY) });
    const third = await rotateRefreshToken(deps, { refreshToken: second.refreshToken, now: at(20 * MS_PER_DAY) });
    const fourth = await rotateRefreshToken(deps, {
      refreshToken: third.refreshToken,
      now: at(REFRESH_TOKEN_TTL_MS - 1),
    });
    const before = await tokenRows();
    const expired = await rejectionOf(
      rotateRefreshToken(deps, { refreshToken: fourth.refreshToken, now: at(REFRESH_TOKEN_TTL_MS) }),
    );

    // Assert
    expect([second.expiresAt, third.expiresAt, fourth.expiresAt]).toEqual([
      FAMILY_EXPIRES_AT,
      FAMILY_EXPIRES_AT,
      FAMILY_EXPIRES_AT,
    ]);
    expectInvalid(expired);
    expect(await tokenRows()).toEqual(before);
    const chain = [
      await rowOf(first),
      await rowOf(second.refreshToken),
      await rowOf(third.refreshToken),
      await rowOf(fourth.refreshToken),
    ];
    expect(
      chain.map(({ familyId, expiresAt, revokedAt, replacedById }) => ({
        familyId,
        expiresAt,
        revokedAt,
        replacedById,
      })),
    ).toEqual([
      {
        familyId: chain[0]?.familyId,
        expiresAt: FAMILY_EXPIRES_AT,
        revokedAt: at(10 * MS_PER_DAY),
        replacedById: chain[1]?.id,
      },
      {
        familyId: chain[0]?.familyId,
        expiresAt: FAMILY_EXPIRES_AT,
        revokedAt: at(20 * MS_PER_DAY),
        replacedById: chain[2]?.id,
      },
      {
        familyId: chain[0]?.familyId,
        expiresAt: FAMILY_EXPIRES_AT,
        revokedAt: at(REFRESH_TOKEN_TTL_MS - 1),
        replacedById: chain[3]?.id,
      },
      { familyId: chain[0]?.familyId, expiresAt: FAMILY_EXPIRES_AT, revokedAt: null, replacedById: null },
    ]);
  });

  it('accepts a token 1 ms before expires_at', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });

    // Act
    const rotated = await rotateRefreshToken(deps, { refreshToken, now: at(REFRESH_TOKEN_TTL_MS - 1) });

    // Assert
    expect(rotated).toEqual({
      userId,
      refreshToken: expect.stringMatching(RAW_REFRESH_TOKEN),
      expiresAt: FAMILY_EXPIRES_AT,
    });
    expect((await rowOf(refreshToken)).revokedAt).toEqual(at(REFRESH_TOKEN_TTL_MS - 1));
  });

  it.each([
    { case: 'exactly at expires_at', offsetMs: REFRESH_TOKEN_TTL_MS },
    { case: '1 ms after expires_at', offsetMs: REFRESH_TOKEN_TTL_MS + 1 },
  ])('rejects a token $case with InvalidRefreshTokenError and changes nothing', async ({ offsetMs }) => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    const before = await tokenRows();

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken, now: at(offsetMs) }));

    // Assert
    expectInvalid(error);
    expect(await tokenRows()).toEqual(before);
  });

  it('honours expires_at as stored in the database (an earlier expiry set directly is enforced)', async () => {
    // Arrange: shorten the family in the DB; the rule is read from the row, not recomputed from created_at
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    await testPrisma.refreshToken.update({
      where: { tokenHash: expectedSha256Hex(refreshToken) },
      data: { expiresAt: at(MS_PER_DAY) },
    });
    const before = await tokenRows();

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken, now: at(MS_PER_DAY) }));

    // Assert
    expectInvalid(error);
    expect(await tokenRows()).toEqual(before);
  });

  it.each([
    {
      case: 'a random well-formed token that was never issued',
      present: (): string => randomBytes(32).toString('base64url'),
    },
    { case: 'an empty string', present: (): string => '' },
    { case: 'the stored SHA-256 hash of a real token', present: (issued: string): string => expectedSha256Hex(issued) },
  ])('rejects $case with InvalidRefreshTokenError and changes nothing', async ({ present }) => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    const presented = present(refreshToken);
    const before = await tokenRows();

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken: presented, now: at(MS_PER_DAY) }));

    // Assert
    expectInvalid(error);
    expect(await tokenRows()).toEqual(before);
  });

  it('on reuse of a rotated token revokes the whole family and throws RefreshTokenReusedError; other families stay', async () => {
    // Arrange: family F1 (first → second), family F2 of the same user, family F3 of another user
    const annaId = await insertUser(ANNA.email, ANNA.email);
    const borisId = await insertUser(BORIS.email, BORIS.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId: annaId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    const { refreshToken: otherLogin } = await issueRefreshToken(deps, { userId: annaId, now: T0 });
    const { refreshToken: borisToken } = await issueRefreshToken(deps, { userId: borisId, now: T0 });
    const before = await tokenRows();
    const secondRow = await rowOf(second.refreshToken);
    const reusedAt = at(2 * MS_PER_DAY);

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken: first, now: reusedAt }));

    // Assert: the error is committed together with the revocation (not rolled back with it)
    expectReused(error);
    expect(await tokenRows()).toEqual(withChanges(before, { [secondRow.id]: { revokedAt: reusedAt } }));
    expect((await rowOf(first)).revokedAt).toEqual(at(MS_PER_DAY));
    expect((await rowOf(otherLogin)).revokedAt).toBeNull();
    expect((await rowOf(borisToken)).revokedAt).toBeNull();
  });

  it('treats a token that is both expired and already rotated as reuse: RefreshTokenReusedError, family revoked', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    const before = await tokenRows();
    const secondRow = await rowOf(second.refreshToken);

    // Act: presented exactly at the family's expiry — reuse detection wins over expiry
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken: first, now: at(REFRESH_TOKEN_TTL_MS) }));

    // Assert
    expectReused(error);
    expect(await tokenRows()).toEqual(withChanges(before, { [secondRow.id]: { revokedAt: at(REFRESH_TOKEN_TTL_MS) } }));
  });

  it('detects reuse of a token two rotations back and revokes the current head of the chain', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    const third = await rotateRefreshToken(deps, { refreshToken: second.refreshToken, now: at(2 * MS_PER_DAY) });
    const before = await tokenRows();
    const thirdRow = await rowOf(third.refreshToken);

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken: first, now: at(3 * MS_PER_DAY) }));

    // Assert
    expectReused(error);
    expect(await tokenRows()).toEqual(withChanges(before, { [thirdRow.id]: { revokedAt: at(3 * MS_PER_DAY) } }));
  });

  it('rejects the newest token of a family revoked for reuse with InvalidRefreshTokenError, changing nothing', async () => {
    // Arrange: second was revoked by reuse detection (no replaced_by_id), not by a rotation
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    expectReused(await rejectionOf(rotateRefreshToken(deps, { refreshToken: first, now: at(2 * MS_PER_DAY) })));
    const before = await tokenRows();

    // Act
    const error = await rejectionOf(
      rotateRefreshToken(deps, { refreshToken: second.refreshToken, now: at(3 * MS_PER_DAY) }),
    );

    // Assert
    expectInvalid(error);
    expect(await tokenRows()).toEqual(before);
  });

  it('rejects a token after logout with InvalidRefreshTokenError (not reuse) and changes nothing', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    await revokeRefreshToken(deps, { refreshToken, now: at(MS_PER_DAY) });
    const before = await tokenRows();

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken, now: at(2 * MS_PER_DAY) }));

    // Assert
    expectInvalid(error);
    expect(await tokenRows()).toEqual(before);
  });

  it('lets exactly one of two concurrent rotations of the same token win; the loser triggers reuse and revokes the family', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    const original = await rowOf(refreshToken);
    const now = at(MS_PER_DAY);

    // Act: both rotations are in flight (blocked on the token row) before either can write
    const results = await raceBehindRefreshTokenLock(original.id, 2, () => [
      rotateRefreshToken(deps, { refreshToken, now }),
      rotateRefreshToken(deps, { refreshToken, now }),
    ]);

    // Assert: one winner, one RefreshTokenReusedError; the loser left no token of its own behind
    const winners = fulfilled(results);
    const losers = rejections(results);
    expect(winners).toEqual([
      { userId, refreshToken: expect.stringMatching(RAW_REFRESH_TOKEN), expiresAt: FAMILY_EXPIRES_AT },
    ]);
    expect(losers).toHaveLength(1);
    expectReused(losers[0]);
    const winnerRow = await rowOf(winners[0]?.refreshToken ?? '');
    expect(await tokenRows()).toEqual(
      [
        { ...original, revokedAt: now, replacedById: winnerRow.id },
        {
          id: winnerRow.id,
          userId,
          familyId: original.familyId,
          tokenHash: expectedSha256Hex(winners[0]?.refreshToken ?? ''),
          expiresAt: FAMILY_EXPIRES_AT,
          createdAt: winnerRow.createdAt,
          revokedAt: now,
          replacedById: null,
        },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
    );
  });
});

describe('revokeRefreshToken', () => {
  it('revokes every active token of the family at now and leaves other families untouched', async () => {
    // Arrange: family F1 (first → second), family F2 of the same user, family F3 of another user
    const annaId = await insertUser(ANNA.email, ANNA.email);
    const borisId = await insertUser(BORIS.email, BORIS.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId: annaId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    await issueRefreshToken(deps, { userId: annaId, now: T0 });
    await issueRefreshToken(deps, { userId: borisId, now: T0 });
    const before = await tokenRows();
    const secondRow = await rowOf(second.refreshToken);

    // Act
    const result = await revokeRefreshToken(deps, { refreshToken: second.refreshToken, now: at(2 * MS_PER_DAY) });

    // Assert: first keeps its rotation timestamp; only the active head changes
    expect(result).toBeUndefined();
    expect(await tokenRows()).toEqual(withChanges(before, { [secondRow.id]: { revokedAt: at(2 * MS_PER_DAY) } }));
  });

  it('is idempotent: a second logout with the same token succeeds and changes nothing', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    await revokeRefreshToken(deps, { refreshToken, now: at(MS_PER_DAY) });
    const before = await tokenRows();

    // Act
    const result = await revokeRefreshToken(deps, { refreshToken, now: at(2 * MS_PER_DAY) });

    // Assert
    expect(result).toBeUndefined();
    expect(before.map(({ revokedAt }) => revokedAt)).toEqual([at(MS_PER_DAY)]);
    expect(await tokenRows()).toEqual(before);
  });

  it('with a token already revoked by rotation revokes the rest of its family, keeping earlier revoked_at', async () => {
    // Arrange: family F1 first → second → third, plus another family of the same user and one of another user
    const annaId = await insertUser(ANNA.email, ANNA.email);
    const borisId = await insertUser(BORIS.email, BORIS.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId: annaId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    const third = await rotateRefreshToken(deps, { refreshToken: second.refreshToken, now: at(2 * MS_PER_DAY) });
    await issueRefreshToken(deps, { userId: annaId, now: T0 });
    await issueRefreshToken(deps, { userId: borisId, now: T0 });
    const before = await tokenRows();
    const thirdRow = await rowOf(third.refreshToken);

    // Act: logout presents the oldest (rotated) token
    const result = await revokeRefreshToken(deps, { refreshToken: first, now: at(3 * MS_PER_DAY) });

    // Assert: no error; only the active head of F1 changes
    expect(result).toBeUndefined();
    expect(await tokenRows()).toEqual(withChanges(before, { [thirdRow.id]: { revokedAt: at(3 * MS_PER_DAY) } }));
  });

  it('with a token revoked by reuse detection (family already revoked) succeeds and changes nothing', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    expectReused(await rejectionOf(rotateRefreshToken(deps, { refreshToken: first, now: at(2 * MS_PER_DAY) })));
    const before = await tokenRows();

    // Act
    const result = await revokeRefreshToken(deps, { refreshToken: second.refreshToken, now: at(3 * MS_PER_DAY) });

    // Assert
    expect(result).toBeUndefined();
    expect(await tokenRows()).toEqual(before);
  });

  it.each([
    { case: 'a random well-formed token that was never issued', token: randomBytes(32).toString('base64url') },
    { case: 'an empty string', token: '' },
  ])('succeeds without changes for $case', async ({ token }) => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    await issueRefreshToken(deps, { userId, now: T0 });
    const before = await tokenRows();

    // Act
    const result = await revokeRefreshToken(deps, { refreshToken: token, now: at(MS_PER_DAY) });

    // Assert
    expect(result).toBeUndefined();
    expect(await tokenRows()).toEqual(before);
  });
});

/** rotateRefreshToken reduced to the raw token it hands out, so it can share a race with logout. */
async function rotatedRaw(refreshToken: string, now: Date): Promise<string | null> {
  const rotated = await rotateRefreshToken(deps, { refreshToken, now });
  return rotated.refreshToken;
}

/** revokeRefreshToken in a race whose contenders return the raw token they hand out (logout hands out none). */
async function loggedOut(refreshToken: string, now: Date): Promise<string | null> {
  await revokeRefreshToken(deps, { refreshToken, now });
  return null;
}

describe('logout racing a rotation of the same token', () => {
  it('rotation first, then logout: the token handed out by the rotation ends up revoked', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    const original = await rowOf(refreshToken);
    const rotateAt = at(MS_PER_DAY);
    const logoutAt = at(MS_PER_DAY + MS_PER_SECOND);

    // Act: the rotation queues on the token row first, the logout right behind it
    const results = await queueBehindRefreshTokenLock(original.id, [
      async () => rotatedRaw(refreshToken, rotateAt),
      async () => loggedOut(refreshToken, logoutAt),
    ]);

    // Assert: both succeed; no token of the family stays active
    expect(results).toEqual([
      { status: 'fulfilled', value: expect.stringMatching(RAW_REFRESH_TOKEN) },
      { status: 'fulfilled', value: null },
    ]);
    const handedOut = await rowOf(fulfilled(results)[0] ?? '');
    expect(await tokenRows()).toEqual(
      [
        { ...original, revokedAt: rotateAt, replacedById: handedOut.id },
        {
          ...handedOut,
          familyId: original.familyId,
          expiresAt: FAMILY_EXPIRES_AT,
          revokedAt: logoutAt,
          replacedById: null,
        },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it('logout first, then rotation: the rotation is refused and hands out no token', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
    const original = await rowOf(refreshToken);
    const logoutAt = at(MS_PER_DAY);

    // Act: the logout queues on the token row first, the rotation right behind it
    const results = await queueBehindRefreshTokenLock(original.id, [
      async () => loggedOut(refreshToken, logoutAt),
      async () => rotatedRaw(refreshToken, at(MS_PER_DAY + MS_PER_SECOND)),
    ]);

    // Assert
    expect(results[0]).toEqual({ status: 'fulfilled', value: null });
    expectInvalid(rejectionReason(results[1]));
    expect(await tokenRows()).toEqual([{ ...original, revokedAt: logoutAt }]);
  });
});

describe('family revocation racing a legitimate rotation in the same family', () => {
  it.each([
    {
      trigger: 'reuse of the rotated token',
      revokeWith: async (token: string, now: Date) => rotatedRaw(token, now),
      settled: { status: 'rejected', reason: expect.any(RefreshTokenReusedError) },
    },
    {
      trigger: 'logout with the rotated token',
      revokeWith: async (token: string, now: Date) => loggedOut(token, now),
      settled: { status: 'fulfilled', value: null },
    },
  ])(
    '$trigger while second → third rotates leaves no active token, third included',
    async ({ revokeWith, settled }) => {
      // Arrange: first → second; second is the active head
      const userId = await insertUser(ANNA.email, ANNA.email);
      const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });
      const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
      const before = await tokenRows();
      const secondRow = await rowOf(second.refreshToken);
      const rotateAt = at(2 * MS_PER_DAY);
      const revokeAt = at(2 * MS_PER_DAY + MS_PER_SECOND);

      // Act: the rotation of second queues on its row first; the revocation of the family comes right behind it
      const results = await queueBehindRefreshTokenLock(secondRow.id, [
        async () => rotatedRaw(second.refreshToken, rotateAt),
        async () => revokeWith(first, revokeAt),
      ]);

      // Assert: the rotation hands out third, and the family revocation reaches it
      expect(results[0]).toEqual({ status: 'fulfilled', value: expect.stringMatching(RAW_REFRESH_TOKEN) });
      expect(results[1]).toEqual(settled);
      const third = await rowOf(fulfilled(results)[0] ?? '');
      expect(await tokenRows()).toEqual(
        [
          ...withChanges(before, { [secondRow.id]: { revokedAt: rotateAt, replacedById: third.id } }),
          {
            ...third,
            familyId: secondRow.familyId,
            expiresAt: FAMILY_EXPIRES_AT,
            revokedAt: revokeAt,
            replacedById: null,
          },
        ].toSorted((a, b) => a.id.localeCompare(b.id)),
      );
    },
  );
});

describe('rotateRefreshToken failing mid-way', () => {
  it.each([
    { step: 'inserting the new token', operation: 'INSERT' },
    { step: 'revoking the presented token', operation: 'UPDATE' },
  ] as const)(
    'rolls back completely when $step fails: presented token still active, no new row',
    async ({ operation }) => {
      // Arrange
      const userId = await insertUser(ANNA.email, ANNA.email);
      const { refreshToken } = await issueRefreshToken(deps, { userId, now: T0 });
      const before = await tokenRows();

      await withFailingTrigger('refresh_tokens', operation, 'refresh token write failed', async () => {
        // Act
        const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken, now: at(MS_PER_DAY) }));

        // Assert
        expect(toDbErrorInfo(error)).toEqual({
          prismaCode: 'P2039',
          kind: 'postgres',
          pgCode: 'P0001',
          constraint: undefined,
          pgMessage: 'refresh token write failed',
        });
        expect(await tokenRows()).toEqual(before);
      });
    },
  );
});

describe('rotated token presented after the family was logged out', () => {
  it('is still reuse: RefreshTokenReusedError and no row changes', async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.email);
    const { refreshToken: first } = await issueRefreshToken(deps, { userId, now: T0 });
    const second = await rotateRefreshToken(deps, { refreshToken: first, now: at(MS_PER_DAY) });
    await revokeRefreshToken(deps, { refreshToken: second.refreshToken, now: at(2 * MS_PER_DAY) });
    const before = await tokenRows();

    // Act
    const error = await rejectionOf(rotateRefreshToken(deps, { refreshToken: first, now: at(3 * MS_PER_DAY) }));

    // Assert
    expectReused(error);
    expect(await tokenRows()).toEqual(before);
  });
});
