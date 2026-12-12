import { createHash, randomBytes } from 'node:crypto';
import type { FamilyRevocation, NewRefreshToken, StoredRefreshToken } from '../../types.ts';
import type { Tx } from '../../../platform/db/types.ts';

const TOKEN_BYTES = 32;

/** Only the SHA-256 of a token is stored, so a database leak does not leak usable tokens. */
function hashRefreshToken(refreshToken: string): string {
  return createHash('sha256').update(refreshToken).digest('hex');
}

/** Inserts a token row and returns its id with the raw token, which exists nowhere else. */
export async function insertRefreshToken(tx: Tx, token: NewRefreshToken): Promise<{ id: string; refreshToken: string }> {
  const refreshToken = randomBytes(TOKEN_BYTES).toString('base64url');
  const { id } = await tx.refreshToken.create({
    data: { ...token, tokenHash: hashRefreshToken(refreshToken) },
    select: { id: true },
  });
  return { id, refreshToken };
}

/**
 * Finds the presented token with its family locked, then its row locked. Every rotation and revocation of a family
 * serializes on the family lock, so a family revocation always sees tokens a concurrent rotation committed.
 * Lock order (family, then row) is the same everywhere, so these paths cannot deadlock.
 */
export async function findLockedRefreshToken(tx: Tx, refreshToken: string): Promise<StoredRefreshToken | null> {
  const tokenHash = hashRefreshToken(refreshToken);
  // family_id never changes, so reading it without a lock is safe.
  const token = await tx.refreshToken.findUnique({ where: { tokenHash }, select: { familyId: true } });
  if (token === null) {
    return null;
  }
  await lockFamily(tx, token.familyId);
  return lockAndReadToken(tx, tokenHash);
}

async function lockFamily(tx: Tx, familyId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${familyId}, 0))`;
}

// Concurrent uses of one token must serialize so exactly one rotation sees it active.
async function lockAndReadToken(tx: Tx, tokenHash: string): Promise<StoredRefreshToken | null> {
  await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE token_hash = ${tokenHash} FOR UPDATE`;
  return tx.refreshToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, familyId: true, expiresAt: true, revokedAt: true, replacedById: true },
  });
}

/** Revokes the still-active tokens of a family; earlier revocation timestamps are kept. */
export async function revokeFamily(tx: Tx, revocation: FamilyRevocation): Promise<void> {
  await tx.refreshToken.updateMany({
    where: { familyId: revocation.familyId, revokedAt: null },
    data: { revokedAt: revocation.now },
  });
}
