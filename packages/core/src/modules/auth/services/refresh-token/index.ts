import { randomUUID } from 'node:crypto';
import { InvalidRefreshTokenError, RefreshTokenReusedError } from '../../../../shared/errors/domain-errors/index.ts';
import { refreshTokenRepository } from '../../repositories/refresh-token/index.ts';
import type {
  IssueRefreshTokenInput,
  IssuedRefreshToken,
  RevokeRefreshTokenInput,
  RotateRefreshTokenInput,
  RotatedRefreshToken,
  StoredRefreshToken,
} from '../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';
import { timedOperation } from '../../../../platform/logger/timed-operation/index.ts';
import type { LogDeps } from '../../../../platform/logger/types.ts';
import { MS_PER_DAY } from '../../../../shared/time/index.ts';

const REFRESH_TOKEN_TTL_DAYS = 30;
/** Absolute lifetime of a token family, counted from login; rotation never extends it. */
export const REFRESH_TOKEN_TTL_MS = REFRESH_TOKEN_TTL_DAYS * MS_PER_DAY;

const REUSED = Symbol('reused');

/** Starts a new token family for a login. */
export async function issueRefreshToken(deps: Deps, input: IssueRefreshTokenInput): Promise<IssuedRefreshToken> {
  return startTokenFamily(deps.prisma, input);
}

/** Inserts the first token of a new family on the given client, so a caller can commit it with other writes. */
export async function startTokenFamily(db: Tx, input: IssueRefreshTokenInput): Promise<IssuedRefreshToken> {
  const expiresAt = new Date(input.now.getTime() + REFRESH_TOKEN_TTL_MS);
  const { refreshToken } = await refreshTokenRepository.insert(db, {
    userId: input.userId,
    familyId: randomUUID(),
    expiresAt,
  });
  return { refreshToken, expiresAt };
}

/**
 * Replaces an active token with a new one of the same family and expiry. Presenting a token already replaced
 * by rotation is reuse: the whole family is revoked (committed) and RefreshTokenReusedError is thrown.
 */
export async function rotateRefreshToken(
  deps: Deps & LogDeps,
  input: RotateRefreshTokenInput,
): Promise<RotatedRefreshToken> {
  // No token in the fields: it is a secret.
  return timedOperation(deps.logger, { operation: 'refresh_token.rotate' }, async () =>
    rotateRefreshTokenUntimed(deps, input),
  );
}

async function rotateRefreshTokenUntimed(deps: Deps, input: RotateRefreshTokenInput): Promise<RotatedRefreshToken> {
  const result = await deps.prisma.$transaction(async (tx) => rotateInTx(tx, input));
  if (result === REUSED) {
    throw new RefreshTokenReusedError();
  }
  return result;
}

// Reuse is returned, not thrown, so the family revocation commits instead of rolling back with the error.
async function rotateInTx(tx: Tx, input: RotateRefreshTokenInput): Promise<RotatedRefreshToken | typeof REUSED> {
  const token = await refreshTokenRepository.findLocked(tx, input.refreshToken);
  if (token === null) {
    throw new InvalidRefreshTokenError();
  }
  // Checked before expiry: reuse of a stolen token is the stronger signal.
  if (token.replacedById !== null) {
    await refreshTokenRepository.revokeFamily(tx, { familyId: token.familyId, now: input.now });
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
  const replacement = await refreshTokenRepository.insert(tx, { userId, familyId, expiresAt });
  await refreshTokenRepository.markReplaced(tx, token.id, { id: replacement.id, now });
  return { userId, refreshToken: replacement.refreshToken, expiresAt };
}

/** Logout: revokes the token's whole family. Unknown or already revoked tokens succeed silently (reveal nothing). */
export async function revokeRefreshToken(deps: Deps, input: RevokeRefreshTokenInput): Promise<void> {
  await deps.prisma.$transaction(async (tx) => revokeInTx(tx, input));
}

// The family advisory lock serializes logout with a concurrent rotation in the same family, so no new token outlives logout.
async function revokeInTx(tx: Tx, input: RevokeRefreshTokenInput): Promise<void> {
  const token = await refreshTokenRepository.findLocked(tx, input.refreshToken);
  if (token === null) {
    return;
  }
  await refreshTokenRepository.revokeFamily(tx, { familyId: token.familyId, now: input.now });
}
