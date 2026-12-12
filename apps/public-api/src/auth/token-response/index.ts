import type { TokenResponse } from '@orders/contracts';
import type { IssuedTokens } from '../../types.ts';
import { ACCESS_TOKEN_TTL_SECONDS } from '../access-token/index.ts';

const TOKEN_TYPE = 'Bearer';

export function toTokenResponse(tokens: IssuedTokens): TokenResponse {
  return {
    accessToken: tokens.accessToken,
    tokenType: TOKEN_TYPE,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    refreshToken: tokens.refreshToken,
    refreshExpiresAt: tokens.refreshExpiresAt.toISOString(),
  };
}
