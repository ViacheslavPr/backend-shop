import { INT4_MAX } from '@orders/contracts';
import type { User } from '../../entities/user/index.ts';
import type { NewUser } from '../../types.ts';
import type { Tx } from '../../../../platform/db/types.ts';

/** The users table. Every method runs on the client it is given: `deps.prisma` or the service's `tx`. */
export const userRepository = {
  /** Inserts a user; returns it without the password hash. A taken email rejects with the DB unique violation. */
  async create(db: Tx, data: NewUser): Promise<User> {
    return db.user.create({
      data: { email: data.email, name: data.name, passwordHash: data.passwordHash },
      select: { id: true, email: true, name: true, createdAt: true },
    });
  },

  /** What a login check needs: the id and the stored password hash. */
  async findCredentialsByEmail(db: Tx, email: string): Promise<{ readonly id: number; readonly passwordHash: string } | null> {
    return db.user.findUnique({ where: { email }, select: { id: true, passwordHash: true } });
  },

  /** users.id is int4 from 1: an id outside that range cannot exist, so it answers false without a query. */
  async exists(db: Tx, id: number): Promise<boolean> {
    if (!isStorableUserId(id)) {
      return false;
    }
    return (await db.user.findUnique({ where: { id }, select: { id: true } })) !== null;
  },
};

function isStorableUserId(id: number): boolean {
  return Number.isInteger(id) && id >= 1 && id <= INT4_MAX;
}
