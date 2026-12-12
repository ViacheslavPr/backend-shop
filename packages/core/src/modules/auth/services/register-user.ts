import { isUniqueViolation } from '../../../shared/errors/db-errors.ts';
import { EmailTakenError } from '../../../shared/errors/domain-errors.ts';
import { hashPassword } from './password.ts';
import type { RegisterUserInput, User } from '../../types.ts';
import type { Deps } from '../../../platform/db/types.ts';

/** Stores a user with an argon2id password hash; a taken email (also when losing a race) → EmailTakenError. */
export async function registerUser(deps: Deps, input: RegisterUserInput): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  try {
    return await deps.prisma.user.create({
      data: { email: input.email, name: input.name, passwordHash },
      select: { id: true, email: true, name: true, createdAt: true },
    });
  } catch (error: unknown) {
    throw toRegistrationError(error);
  }
}

// email is the only unique column a new user can collide on, so any unique violation means "taken".
function toRegistrationError(error: unknown): unknown {
  return isUniqueViolation(error) ? new EmailTakenError() : error;
}
