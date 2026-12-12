import { InvalidCredentialsError } from '../../../shared/errors/domain-errors.ts';
import { DUMMY_PASSWORD_HASH, isPasswordValid } from './password.ts';
import type { Deps, VerifyCredentialsInput } from '../../types.ts';

/** Unknown email and wrong password fail identically (same error, comparable time). */
export async function verifyCredentials(deps: Deps, input: VerifyCredentialsInput): Promise<{ userId: number }> {
  const user = await deps.prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true, passwordHash: true },
  });
  const isValid = await isPasswordValid(user?.passwordHash ?? DUMMY_PASSWORD_HASH, input.password);
  if (user === null || !isValid) {
    throw new InvalidCredentialsError();
  }
  return { userId: user.id };
}
