import { isUniqueViolation } from '../../../../platform/db/db-errors/index.ts';
import { EmailTakenError, InvalidCredentialsError } from '../../../../shared/errors/domain-errors/index.ts';
import { userRepository } from '../../repositories/user/index.ts';
import { DUMMY_PASSWORD_HASH, hashPassword, isPasswordValid } from '../password/index.ts';
import { startTokenFamily } from '../refresh-token/index.ts';
import type { User } from '../../entities/user/index.ts';
import type { NewUser, RegisterUserInput, RegisteredUserSession, VerifyCredentialsInput } from '../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';

/** Stores a user with an argon2id password hash; a taken email (also when losing a race) → EmailTakenError. */
export async function registerUser(deps: Deps, input: RegisterUserInput): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  try {
    return await userRepository.create(deps.prisma, { email: input.email, name: input.name, passwordHash });
  } catch (error: unknown) {
    throw toRegistrationError(error);
  }
}

/**
 * Stores a user and the first token of a new family in one transaction, so a failed token insert leaves no account.
 * The password is hashed before the transaction opens: argon2 is slow and must not hold a connection.
 */
export async function registerUserWithSession(
  deps: Deps,
  input: RegisterUserInput,
  now: Date,
): Promise<RegisteredUserSession> {
  const user = { email: input.email, name: input.name, passwordHash: await hashPassword(input.password) };
  try {
    return await deps.prisma.$transaction(async (tx) => createUserWithSession(tx, user, now));
  } catch (error: unknown) {
    throw toRegistrationError(error);
  }
}

async function createUserWithSession(tx: Tx, user: NewUser, now: Date): Promise<RegisteredUserSession> {
  const { id: userId } = await userRepository.create(tx, user);
  const { refreshToken, expiresAt } = await startTokenFamily(tx, { userId, now });
  return { userId, refreshToken, expiresAt };
}

// email is the only unique column a new user can collide on, so any unique violation means "taken".
// The refresh token's unique token_hash cannot collide in practice (32 random bytes).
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
