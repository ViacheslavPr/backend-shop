import { testPrisma } from '../db/truncate/index.ts';

/** The two users tests register or insert. Not the seed users: tests must not depend on seed-data. */
export const ANNA = { email: 'anna@example.com', name: 'Anna', password: 'anna-secret-password-1' } as const;
export const BORIS = { email: 'boris@example.com', name: 'Boris', password: 'boris-secret-password-2' } as const;

/** password_hash of users inserted straight into the DB: not argon2, so such a user can never log in. */
export const FIXTURE_PASSWORD_HASH = 'fixture-password-hash';

/** password_hash marker that migration #2 (20261209142410_core) wrote into pre-existing users; argon2 cannot decode it. */
export const LEGACY_PASSWORD_HASH = '!legacy-no-password';

/** Inserts a user directly (no argon2 work; FIXTURE_PASSWORD_HASH) and returns its id. */
export async function insertUser(email: string, name: string): Promise<number> {
  const created = await testPrisma.user.create({
    data: { email, name, passwordHash: FIXTURE_PASSWORD_HASH },
    select: { id: true },
  });
  return created.id;
}
