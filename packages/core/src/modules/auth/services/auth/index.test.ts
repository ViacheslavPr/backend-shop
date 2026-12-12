import { performance } from 'node:perf_hooks';
import { verify as argon2Verify } from '@node-rs/argon2';
import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { RegisterRequest } from '@orders/contracts';
import { captureRejection, testPrisma, truncateAll } from '@orders/core/testing';
import {
  DomainError,
  EmailTakenError,
  InvalidCredentialsError,
  registerUser,
  verifyCredentials,
} from '../../../../index.ts';
import type { User } from '../../../../index.ts';
import { raceBehindUncommittedUser, rejectionReason } from '../../../../testing/domain-helpers/index.ts';

const deps = { prisma: testPrisma };

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const ANNA = { email: 'anna@example.com', name: 'Anna', password: 'anna-secret-password-1' } as const;
const BORIS = { email: 'boris@example.com', name: 'Boris', password: 'boris-secret-password-2' } as const;

/** PHC string of argon2id: $argon2id$v=19$m=<mem>,t=<time>,p=<par>$<salt>$<hash> (base64 without padding). */
const ARGON2ID_PHC = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

/** password_hash marker that migration #2 wrote into pre-existing users (progress ledger ruling). */
const LEGACY_PASSWORD_HASH = '!legacy-no-password';

interface UserRow {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly createdAt: Date;
}

/** Every users row (all columns), ordered by id. */
async function userRows(): Promise<UserRow[]> {
  return testPrisma.user.findMany({ orderBy: { id: 'asc' } });
}

/** Rows of every table registerUser/verifyCredentials must never touch. */
async function otherTablesState(): Promise<{ readonly refreshTokens: number; readonly orders: number; readonly outbox: number }> {
  return {
    refreshTokens: await testPrisma.refreshToken.count(),
    orders: await testPrisma.order.count(),
    outbox: await testPrisma.outboxEvent.count(),
  };
}

const UNTOUCHED = { refreshTokens: 0, orders: 0, outbox: 0 } as const;

/** Asserts `error` is the one EmailTakenError every duplicate registration must produce. */
function expectEmailTaken(error: unknown): void {
  expect(error).toBeInstanceOf(EmailTakenError);
  expect(error).toMatchObject({ name: 'EmailTakenError', code: 'EMAIL_TAKEN', message: 'Email is already taken' });
}

/** The observable identity of a login failure: anything that differs here would enumerate users. */
function failureIdentity(error: unknown): { readonly isInvalidCredentials: boolean; readonly fields: unknown } {
  return {
    isInvalidCredentials: error instanceof InvalidCredentialsError,
    fields: error instanceof DomainError ? { name: error.name, code: error.code, message: error.message } : error,
  };
}

const INVALID_CREDENTIALS = {
  isInvalidCredentials: true,
  fields: { name: 'InvalidCredentialsError', code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
} as const;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

/** Duration of one verifyCredentials call that is expected to fail, in ms. */
async function failedLoginMs(email: string, password: string): Promise<number> {
  const startedAt = performance.now();
  const error = await captureRejection(verifyCredentials(deps, { email, password }));
  const elapsed = performance.now() - startedAt;
  expect(failureIdentity(error)).toEqual(INVALID_CREDENTIALS);
  return elapsed;
}

describe('User domain type', () => {
  it('has exactly id (number), email, name (string) and createdAt (Date) — never the password hash', () => {
    expectTypeOf<keyof User>().toEqualTypeOf<'id' | 'email' | 'name' | 'createdAt'>();
    expectTypeOf<User['id']>().toEqualTypeOf<number>();
    expectTypeOf<User['email']>().toEqualTypeOf<string>();
    expectTypeOf<User['name']>().toEqualTypeOf<string>();
    expectTypeOf<User['createdAt']>().toEqualTypeOf<Date>();
  });
});

describe('registerUser', () => {
  it('stores the user and returns it without the password hash', async () => {
    // Act
    const user = await registerUser(deps, ANNA);

    // Assert: the result has exactly the domain fields, and they are the stored row's values
    const [row] = await userRows();
    expect(Object.keys(user).sort()).toEqual(['createdAt', 'email', 'id', 'name']);
    expect(user).toEqual({ id: row?.id, email: ANNA.email, name: ANNA.name, createdAt: row?.createdAt });
    expect(await userRows()).toEqual([
      { id: user.id, email: ANNA.email, name: ANNA.name, passwordHash: expect.any(String), createdAt: user.createdAt },
    ]);
    expect(await otherTablesState()).toEqual(UNTOUCHED);
  });

  it('stores an argon2id hash of the password, never the password itself', async () => {
    // Act
    await registerUser(deps, ANNA);

    // Assert
    const [row] = await userRows();
    const passwordHash = row?.passwordHash ?? '';
    expect(passwordHash).toMatch(ARGON2ID_PHC);
    expect(passwordHash).not.toContain(ANNA.password);
    expect(await argon2Verify(passwordHash, ANNA.password)).toBe(true);
    expect(await argon2Verify(passwordHash, `${ANNA.password}x`)).toBe(false);
  });

  it('salts every hash: the same password for two users gives two different hashes, each verifiable', async () => {
    // Act
    await registerUser(deps, ANNA);
    await registerUser(deps, { ...BORIS, password: ANNA.password });

    // Assert
    const [anna, boris] = await userRows();
    expect(anna?.passwordHash).not.toBe(boris?.passwordHash);
    expect(await argon2Verify(anna?.passwordHash ?? '', ANNA.password)).toBe(true);
    expect(await argon2Verify(boris?.passwordHash ?? '', ANNA.password)).toBe(true);
  });

  it('registers a second user with a different email (passing side of the uniqueness rule)', async () => {
    // Arrange
    const anna = await registerUser(deps, ANNA);

    // Act
    const boris = await registerUser(deps, BORIS);

    // Assert
    expect(boris.id).not.toBe(anna.id);
    expect((await userRows()).map(({ id, email, name }) => ({ id, email, name }))).toEqual([
      { id: anna.id, email: ANNA.email, name: ANNA.name },
      { id: boris.id, email: BORIS.email, name: BORIS.name },
    ]);
  });

  it('rejects an already registered email with EmailTakenError and leaves the existing user untouched', async () => {
    // Arrange
    await registerUser(deps, ANNA);
    const before = await userRows();

    // Act
    const error = await captureRejection(
      registerUser(deps, { email: ANNA.email, name: 'Impostor', password: 'impostor-password-1' }),
    );

    // Assert
    expectEmailTaken(error);
    expect(await userRows()).toEqual(before);
    expect(await otherTablesState()).toEqual(UNTOUCHED);
  });

  it.each([
    { raw: 'Anna@Example.COM' },
    { raw: '  anna@example.com ' },
    { raw: '  Anna@Example.COM ' },
  ])('rejects $raw (normalized by RegisterRequest) as the taken anna@example.com', async ({ raw }) => {
    // Arrange: the contract normalizes at the boundary, business-logic enforces uniqueness on the result
    await registerUser(deps, ANNA);
    const before = await userRows();
    const input = RegisterRequest.parse({ email: raw, name: 'Impostor', password: 'impostor-password-1' });

    // Act
    const error = await captureRejection(registerUser(deps, input));

    // Assert
    expect(input.email).toBe(ANNA.email);
    expectEmailTaken(error);
    expect(await userRows()).toEqual(before);
  });

  it('maps losing the unique-email race (row committed after its own check) to EmailTakenError', async () => {
    // Arrange: a concurrent registration of the same email holds an uncommitted INSERT
    const winner = { email: ANNA.email, name: 'Winner', passwordHash: LEGACY_PASSWORD_HASH } as const;

    // Act: registerUser finds no user, then its INSERT waits on the unique index until the winner commits
    const [result] = await raceBehindUncommittedUser(winner, 1, () => [registerUser(deps, ANNA)]);

    // Assert: a domain error, not a raw Prisma P2002; only the winner's row exists
    expectEmailTaken(rejectionReason(result));
    expect((await userRows()).map(({ email, name, passwordHash }) => ({ email, name, passwordHash }))).toEqual([winner]);
  });
});

describe('verifyCredentials', () => {
  it('returns the userId of the user whose email and password match', async () => {
    // Arrange: two users, so a wrong lookup cannot return the right id by accident
    await registerUser(deps, BORIS);
    const anna = await registerUser(deps, ANNA);

    // Act
    const result = await verifyCredentials(deps, { email: ANNA.email, password: ANNA.password });

    // Assert
    expect(result).toEqual({ userId: anna.id });
  });

  it('rejects a wrong password and an unknown email with the very same InvalidCredentialsError', async () => {
    // Arrange
    await registerUser(deps, ANNA);
    const before = await userRows();

    // Act
    const wrongPassword = await captureRejection(verifyCredentials(deps, { email: ANNA.email, password: 'not-the-password' }));
    const unknownEmail = await captureRejection(verifyCredentials(deps, { email: 'nobody@example.com', password: ANNA.password }));

    // Assert: same class, name, code and message — the response must not reveal whether the email exists
    expect(failureIdentity(wrongPassword)).toEqual(INVALID_CREDENTIALS);
    expect(failureIdentity(unknownEmail)).toEqual(failureIdentity(wrongPassword));
    expect(await userRows()).toEqual(before);
    expect(await otherTablesState()).toEqual(UNTOUCHED);
  });

  it.each([
    { case: 'other case', password: 'ANNA-SECRET-PASSWORD-1' },
    { case: 'trailing space (passwords are not trimmed)', password: 'anna-secret-password-1 ' },
    { case: 'one character missing', password: 'anna-secret-password-' },
    { case: 'one character extra', password: 'anna-secret-password-12' },
    { case: 'empty', password: '' },
  ])('rejects a password that differs by $case', async ({ password }) => {
    // Arrange
    await registerUser(deps, ANNA);

    // Act
    const error = await captureRejection(verifyCredentials(deps, { email: ANNA.email, password }));

    // Assert
    expect(failureIdentity(error)).toEqual(INVALID_CREDENTIALS);
  });

  it("rejects another user's password for this email", async () => {
    // Arrange
    await registerUser(deps, ANNA);
    await registerUser(deps, BORIS);

    // Act
    const error = await captureRejection(verifyCredentials(deps, { email: ANNA.email, password: BORIS.password }));

    // Assert
    expect(failureIdentity(error)).toEqual(INVALID_CREDENTIALS);
  });

  it.each([
    { case: 'the legacy marker, with the marker as password', passwordHash: LEGACY_PASSWORD_HASH, password: LEGACY_PASSWORD_HASH },
    { case: 'the legacy marker, with an ordinary password', passwordHash: LEGACY_PASSWORD_HASH, password: 'anna-secret-password-1' },
    { case: 'an empty string', passwordHash: '', password: '' },
    { case: 'plaintext equal to the password', passwordHash: 'anna-secret-password-1', password: 'anna-secret-password-1' },
    { case: 'a truncated argon2id PHC string', passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$', password: 'anna-secret-password-1' },
  ])('rejects login with InvalidCredentialsError when password_hash is $case (unparseable)', async ({ passwordHash, password }) => {
    // Arrange: such rows exist only from migration #2 backfill or manual inserts
    await testPrisma.user.create({ data: { email: ANNA.email, name: ANNA.name, passwordHash } });
    const before = await userRows();

    // Act
    const error = await captureRejection(verifyCredentials(deps, { email: ANNA.email, password }));

    // Assert: never a parser/library error, never a success
    expect(failureIdentity(error)).toEqual(INVALID_CREDENTIALS);
    expect(await userRows()).toEqual(before);
  });

  it('spends comparable time on an unknown email as on a wrong password (argon2 runs against a dummy hash)', async () => {
    // Arrange: one warm-up of each path, then 5 measured calls each
    await registerUser(deps, ANNA);
    await failedLoginMs(ANNA.email, 'not-the-password');
    await failedLoginMs('nobody@example.com', 'not-the-password');
    const wrongPasswordMs: number[] = [];
    const unknownEmailMs: number[] = [];

    // Act
    for (let run = 0; run < 5; run += 1) {
      wrongPasswordMs.push(await failedLoginMs(ANNA.email, 'not-the-password'));
      unknownEmailMs.push(await failedLoginMs('nobody@example.com', 'not-the-password'));
    }

    // Assert: median unknown-email time is at least half of the median wrong-password time
    expect(median(unknownEmailMs)).toBeGreaterThanOrEqual(median(wrongPasswordMs) * 0.5);
  });
});

describe('password Unicode normalization (NFC)', () => {
  /** "café" written two ways: precomposed é (U+00E9) and e + combining acute accent (U+0301). */
  const NFC_PASSWORD = 'caf\u00e9-password-1';
  const NFD_PASSWORD = 'cafe\u0301-password-1';

  it('the two spellings differ as strings but are the same NFC text', () => {
    expect(NFC_PASSWORD).not.toBe(NFD_PASSWORD);
    expect(NFD_PASSWORD.normalize('NFC')).toBe(NFC_PASSWORD);
    expect(NFC_PASSWORD.length).toBeGreaterThanOrEqual(12);
  });

  it.each([
    { registered: 'NFD', password: NFD_PASSWORD, login: 'NFC', loginPassword: NFC_PASSWORD },
    { registered: 'NFC', password: NFC_PASSWORD, login: 'NFD', loginPassword: NFD_PASSWORD },
  ])('a password registered in $registered logs in with its $login spelling', async ({ password, loginPassword }) => {
    // Arrange
    const anna = await registerUser(deps, { ...ANNA, password });

    // Act
    const result = await verifyCredentials(deps, { email: ANNA.email, password: loginPassword });

    // Assert: the stored hash is of the NFC form
    expect(result).toEqual({ userId: anna.id });
    const [row] = await userRows();
    expect(await argon2Verify(row?.passwordHash ?? '', NFC_PASSWORD)).toBe(true);
  });

  it('normalization does not merge different passwords: "cafe-password-1" (no accent) is rejected', async () => {
    // Arrange
    await registerUser(deps, { ...ANNA, password: NFC_PASSWORD });

    // Act
    const error = await captureRejection(verifyCredentials(deps, { email: ANNA.email, password: 'cafe-password-1' }));

    // Assert
    expect(failureIdentity(error)).toEqual(INVALID_CREDENTIALS);
  });
});
