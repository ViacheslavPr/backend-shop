import type { User } from '../entities/user.entity.ts';
import type { Tx } from '../../../platform/db/types.ts';

/** The users table. Every method runs on the client it is given: `deps.prisma` or the service's `tx`. */
export const userRepository = {
  /** Inserts a user; returns it without the password hash. A taken email rejects with the DB unique violation. */
  async create(db: Tx, data: { readonly email: string; readonly name: string; readonly passwordHash: string }): Promise<User> {
    return db.user.create({
      data: { email: data.email, name: data.name, passwordHash: data.passwordHash },
      select: { id: true, email: true, name: true, createdAt: true },
    });
  },

  /** What a login check needs: the id and the stored password hash. */
  async findCredentialsByEmail(db: Tx, email: string): Promise<{ readonly id: number; readonly passwordHash: string } | null> {
    return db.user.findUnique({ where: { email }, select: { id: true, passwordHash: true } });
  },
};
