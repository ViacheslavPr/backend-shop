import { userRepository } from '../../repositories/user/index.ts';
import type { Deps } from '../../../../platform/db/types.ts';

/** Whether a user row still exists; lets a valid token of a deleted user be refused. Read-only. */
export async function userExists(deps: Deps, userId: number): Promise<boolean> {
  return userRepository.exists(deps.prisma, userId);
}
