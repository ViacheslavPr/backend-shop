import { TOKEN_TYPE_BEARER } from '@orders/contracts';
import type { TokenResponse } from '@orders/contracts';
import type { IssuedTokens } from '../../types.ts';
import { ACCESS_TOKEN_TTL_SECONDS } from '../access-token/index.ts';

export function toTokenResponse(tokens: IssuedTokens): TokenResponse {
  return {
    accessToken: tokens.accessToken,
    tokenType: TOKEN_TYPE_BEARER,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    refreshToken: tokens.refreshToken,
    refreshExpiresAt: tokens.refreshExpiresAt.toISOString(),
  };
}
