import { isUniqueViolation } from '../../../../platform/db/db-errors/index.ts';
import { EmailTakenError, InvalidCredentialsError } from '../../../../shared/errors/domain-errors/index.ts';
import { userRepository } from '../../repositories/user/index.ts';
import { DUMMY_PASSWORD_HASH, hashPassword, isPasswordValid } from '../password/index.ts';
import type { User } from '../../entities/user/index.ts';
import type { RegisterUserInput, VerifyCredentialsInput } from '../../types.ts';
import type { Deps } from '../../../../platform/db/types.ts';

/** Stores a user with an argon2id password hash; a taken email (also when losing a race) → EmailTakenError. */
export async function registerUser(deps: Deps, input: RegisterUserInput): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  try {
    return await userRepository.create(deps.prisma, { email: input.email, name: input.name, passwordHash });
  } catch (error: unknown) {
    throw toRegistrationError(error);
  }
}

// email is the only unique column a new user can collide on, so any unique violation means "taken".
function toRegistrationError(error: unknown): unknown {
  return isUniqueViolation(error) ? new EmailTakenError() : error;
}

/** Unknown email and wrong password fail identically (same error, comparable time). */
export async function verifyCredentials(deps: Deps, input: VerifyCredentialsInput): Promise<{ userId: number }> {
  const user = await userRepository.findCredentialsByEmail(deps.prisma, input.email);
  const isValid = await isPasswordValid(user?.passwordHash ?? DUMMY_PASSWORD_HASH, input.password);
  if (user === null || !isValid) {
    throw new InvalidCredentialsError();
  }
  return { userId: user.id };
}
