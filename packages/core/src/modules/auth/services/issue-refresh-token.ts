import { randomUUID } from 'node:crypto';
import { insertRefreshToken } from '../repositories/refresh-token-store.ts';
import type { IssueRefreshTokenInput, IssuedRefreshToken } from '../../types.ts';
import type { Deps } from '../../../platform/db/types.ts';

/** Absolute lifetime of a token family, counted from login; rotation never extends it. */
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Starts a new token family for a login. */
export async function issueRefreshToken(deps: Deps, input: IssueRefreshTokenInput): Promise<IssuedRefreshToken> {
  const expiresAt = new Date(input.now.getTime() + REFRESH_TOKEN_TTL_MS);
  const { refreshToken } = await insertRefreshToken(deps.prisma, { userId: input.userId, familyId: randomUUID(), expiresAt });
  return { refreshToken, expiresAt };
}
