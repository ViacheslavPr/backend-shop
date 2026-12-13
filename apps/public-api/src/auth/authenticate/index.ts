import type { FastifyRequest } from 'fastify';
import { TOKEN_TYPE_BEARER } from '@orders/contracts';
import { UnauthorizedError } from '@orders/core/http';
import type { PublicAppDeps } from '../../types.ts';
import { verifyAccessToken } from '../access-token/index.ts';

/**
 * Sent as `www-authenticate` only on the 401 UNAUTHORIZED of the bearer check (RFC 6750);
 * the domain 401s of /auth/* (bad credentials, bad refresh token) carry no challenge.
 */
export const BEARER_CHALLENGE = TOKEN_TYPE_BEARER;

// Exactly one space and a token without whitespace; the scheme is case-insensitive (RFC 9110).
const BEARER_CREDENTIALS = new RegExp(String.raw`^${TOKEN_TYPE_BEARER} (\S+)$`, 'i');

function extractBearerToken(authorization: string | undefined): string {
  const token = BEARER_CREDENTIALS.exec(authorization ?? '')?.[1];
  if (token === undefined) {
    throw new UnauthorizedError(BEARER_CHALLENGE);
  }
  return token;
}

// verifyAccessToken knows nothing about HTTP challenges, so its refusal gets the bearer challenge here.
async function verifyBearerToken(deps: Pick<PublicAppDeps, 'jwtSecret' | 'now'>, token: string): Promise<number> {
  try {
    return await verifyAccessToken(deps.jwtSecret, { token, now: deps.now() });
  } catch (error: unknown) {
    throw error instanceof UnauthorizedError ? new UnauthorizedError(BEARER_CHALLENGE) : error;
  }
}

/** Stateless: returns the user id from the access token without touching the database. */
export async function authenticate(
  request: FastifyRequest,
  deps: Pick<PublicAppDeps, 'jwtSecret' | 'now'>,
): Promise<number> {
  return verifyBearerToken(deps, extractBearerToken(request.headers.authorization));
}
