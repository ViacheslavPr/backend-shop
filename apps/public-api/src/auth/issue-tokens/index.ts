import { InvalidCredentialsError, isForeignKeyViolation, issueRefreshToken } from '@orders/core';
import type { IssuedRefreshToken, IssueRefreshTokenInput } from '@orders/core';
import type { TokenResponse } from '@orders/contracts';
import type { PublicAppDeps } from '../../types.ts';
import { toTokenResponse } from '../token-response/index.ts';
import { signAccessToken } from '../access-token/index.ts';

// The user may be deleted between the credentials check and issuing; the client is not told which happened.
async function issueRefreshTokenForExistingUser(
  deps: PublicAppDeps,
  input: IssueRefreshTokenInput,
): Promise<IssuedRefreshToken> {
  try {
    return await issueRefreshToken(deps, input);
  } catch (error: unknown) {
    throw isForeignKeyViolation(error) ? new InvalidCredentialsError() : error;
  }
}

/** Starts a new session: a fresh access token and a new refresh-token family, both timed by deps.now. */
export async function issueTokens(deps: PublicAppDeps, userId: number): Promise<TokenResponse> {
  const now = deps.now();
  const refresh = await issueRefreshTokenForExistingUser(deps, { userId, now });
  const accessToken = await signAccessToken(deps.jwtSecret, { userId, now });
  return toTokenResponse({ accessToken, refreshToken: refresh.refreshToken, refreshExpiresAt: refresh.expiresAt });
}
