import { afterAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { INT4_MAX } from '@orders/contracts';
import { testPrisma, truncateAll } from '@orders/core/testing';
import { registerUser, userExists } from '../../../../index.ts';
import type { Deps } from '../../../../index.ts';

const deps: Deps = { prisma: testPrisma };

const ANNA = { email: 'anna@example.com', name: 'Anna', password: 'anna-secret-password-1' } as const;
const BORIS = { email: 'boris@example.com', name: 'Boris', password: 'boris-secret-password-2' } as const;

interface UserSnapshot {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly createdAt: Date;
}

async function userRows(): Promise<UserSnapshot[]> {
  return testPrisma.user.findMany({ orderBy: { id: 'asc' } });
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('userExists: public API', () => {
  it('is exported from @orders/core as (deps, userId) => Promise<boolean>', () => {
    expectTypeOf(userExists).toEqualTypeOf<(deps: Deps, userId: number) => Promise<boolean>>();
  });
});

describe('userExists: present and absent users', () => {
  it('answers true for a registered user', async () => {
    const anna = await registerUser(deps, ANNA);

    const exists = await userExists(deps, anna.id);

    expect(exists).toBe(true);
  });

  it('answers false after the user row is deleted', async () => {
    const anna = await registerUser(deps, ANNA);
    await testPrisma.user.delete({ where: { id: anna.id } });

    const exists = await userExists(deps, anna.id);

    expect(exists).toBe(false);
  });

  it('answers per id: one deleted user does not hide or reveal another', async () => {
    const anna = await registerUser(deps, ANNA);
    const boris = await registerUser(deps, BORIS);
    await testPrisma.user.delete({ where: { id: anna.id } });

    const answers = { anna: await userExists(deps, anna.id), boris: await userExists(deps, boris.id) };

    expect(answers).toEqual({ anna: false, boris: true });
  });

  it('answers false on an empty users table', async () => {
    const exists = await userExists(deps, 1);

    expect(exists).toBe(false);
  });

  it('reads only: the users table is unchanged after both answers', async () => {
    const anna = await registerUser(deps, ANNA);
    const before = await userRows();

    await userExists(deps, anna.id);
    await userExists(deps, anna.id + 1);

    expect(await userRows()).toEqual(before);
    expect(await testPrisma.refreshToken.count()).toBe(0);
  });
});

describe('userExists: id boundaries', () => {
  it('answers false for INT4_MAX (last valid id, no such user) without throwing', async () => {
    await registerUser(deps, ANNA);

    const exists = await userExists(deps, INT4_MAX);

    expect(exists).toBe(false);
  });

  it.each([
    { name: 'INT4_MAX + 1 (first id past int4)', id: INT4_MAX + 1 },
    { name: '0', id: 0 },
    { name: '-1', id: -1 },
  ])('answers false for $name instead of throwing a database error', async ({ id }) => {
    await registerUser(deps, ANNA);

    const exists = await userExists(deps, id);

    expect(exists).toBe(false);
  });
});
