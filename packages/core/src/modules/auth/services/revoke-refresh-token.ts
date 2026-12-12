import { findLockedRefreshToken, revokeFamily } from '../repositories/refresh-token-store.ts';
import type { RevokeRefreshTokenInput } from '../../types.ts';
import type { Deps, Tx } from '../../../platform/db/types.ts';

/** Logout: revokes the token's whole family. Unknown or already revoked tokens succeed silently (reveal nothing). */
export async function revokeRefreshToken(deps: Deps, input: RevokeRefreshTokenInput): Promise<void> {
  await deps.prisma.$transaction(async (tx) => revokeInTx(tx, input));
}

// The family advisory lock serializes logout with a concurrent rotation in the same family, so no new token outlives logout.
async function revokeInTx(tx: Tx, input: RevokeRefreshTokenInput): Promise<void> {
  const token = await findLockedRefreshToken(tx, input.refreshToken);
  if (token === null) {
    return;
  }
  await revokeFamily(tx, { familyId: token.familyId, now: input.now });
}
