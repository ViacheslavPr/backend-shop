import { InvalidRefreshTokenError, RefreshTokenReusedError } from '../../../shared/errors/domain-errors.ts';
import { findLockedRefreshToken, insertRefreshToken, revokeFamily } from '../repositories/refresh-token-store.ts';
import type { RotateRefreshTokenInput, RotatedRefreshToken, StoredRefreshToken } from '../../types.ts';
import type { Deps, Tx } from '../../../platform/db/types.ts';

const REUSED = Symbol('reused');

/**
 * Replaces an active token with a new one of the same family and expiry. Presenting a token already replaced
 * by rotation is reuse: the whole family is revoked (committed) and RefreshTokenReusedError is thrown.
 */
export async function rotateRefreshToken(deps: Deps, input: RotateRefreshTokenInput): Promise<RotatedRefreshToken> {
  const result = await deps.prisma.$transaction(async (tx) => rotateInTx(tx, input));
  if (result === REUSED) {
    throw new RefreshTokenReusedError();
  }
  return result;
}

// Reuse is returned, not thrown, so the family revocation commits instead of rolling back with the error.
async function rotateInTx(tx: Tx, input: RotateRefreshTokenInput): Promise<RotatedRefreshToken | typeof REUSED> {
  const token = await findLockedRefreshToken(tx, input.refreshToken);
  if (token === null) {
    throw new InvalidRefreshTokenError();
  }
  // Checked before expiry: reuse of a stolen token is the stronger signal.
  if (token.replacedById !== null) {
    await revokeFamily(tx, { familyId: token.familyId, now: input.now });
    return REUSED;
  }
  if (!isActive(token, input.now)) {
    throw new InvalidRefreshTokenError();
  }
  return replaceToken(tx, token, input.now);
}

function isActive(token: StoredRefreshToken, now: Date): boolean {
  return token.revokedAt === null && now.getTime() < token.expiresAt.getTime();
}

async function replaceToken(tx: Tx, token: StoredRefreshToken, now: Date): Promise<RotatedRefreshToken> {
  const { userId, familyId, expiresAt } = token;
  const replacement = await insertRefreshToken(tx, { userId, familyId, expiresAt });
  await tx.refreshToken.update({ where: { id: token.id }, data: { revokedAt: now, replacedById: replacement.id } });
  return { userId, refreshToken: replacement.refreshToken, expiresAt };
}
