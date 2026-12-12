import type { FastifyRequest } from 'fastify';
import { UnauthorizedError } from '@orders/core/http';
import type { AppDeps } from '../../types.ts';
import { verifyAccessToken } from '../access-token/index.ts';

/** Every 401 of this API tells the client to retry with a bearer token (RFC 6750). */
export const BEARER_CHALLENGE = 'Bearer';

// Exactly one space and a token without whitespace; the scheme is case-insensitive (RFC 9110).
const BEARER_CREDENTIALS = /^Bearer (\S+)$/i;

function extractBearerToken(authorization: string | undefined): string {
  const token = BEARER_CREDENTIALS.exec(authorization ?? '')?.[1];
  if (token === undefined) {
    throw new UnauthorizedError(BEARER_CHALLENGE);
  }
  return token;
}

// verifyAccessToken knows nothing about HTTP challenges, so its refusal gets the bearer challenge here.
async function verifyBearerToken(deps: Pick<AppDeps, 'jwtSecret' | 'now'>, token: string): Promise<number> {
  try {
    return await verifyAccessToken(deps.jwtSecret, { token, now: deps.now() });
  } catch (error: unknown) {
    throw error instanceof UnauthorizedError ? new UnauthorizedError(BEARER_CHALLENGE) : error;
  }
}

/** Stateless: returns the user id from the access token without touching the database. */
export async function authenticate(
  request: FastifyRequest,
  deps: Pick<AppDeps, 'jwtSecret' | 'now'>,
): Promise<number> {
  return verifyBearerToken(deps, extractBearerToken(request.headers.authorization));
}
