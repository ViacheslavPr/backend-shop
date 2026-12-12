import { SignJWT, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { INT4_MAX } from '@orders/contracts';
import { MS_PER_SECOND } from '@orders/core';
import { CANONICAL_POSITIVE_INTEGER, UnauthorizedError } from '@orders/core/http';

export const ACCESS_TOKEN_TTL_SECONDS = 900;

const ALGORITHM = 'HS256';
const TOKEN_TYPE = 'JWT';
const REQUIRED_CLAIMS = ['sub', 'iat', 'exp'];
const encoder = new TextEncoder();

function toKey(secret: string): Uint8Array {
  return encoder.encode(secret);
}

export async function signAccessToken(secret: string, input: { userId: number; now: Date }): Promise<string> {
  const issuedAt = Math.floor(input.now.getTime() / MS_PER_SECOND);
  return new SignJWT()
    .setProtectedHeader({ alg: ALGORITHM, typ: TOKEN_TYPE })
    .setSubject(String(input.userId))
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ACCESS_TOKEN_TTL_SECONDS)
    .sign(toKey(secret));
}

function parseUserId(subject: unknown): number {
  const userId = typeof subject === 'string' && CANONICAL_POSITIVE_INTEGER.test(subject) ? Number(subject) : 0;
  if (userId < 1 || userId > INT4_MAX) {
    throw new UnauthorizedError();
  }
  return userId;
}

// jose's maxTokenAge rejects an old or future iat; it does not cap the lifetime (exp - iat) the token claims.
function assertLifetimeWithinTtl(payload: JWTPayload): void {
  const { iat, exp } = payload;
  if (iat === undefined || exp === undefined || exp - iat > ACCESS_TOKEN_TTL_SECONDS) {
    throw new UnauthorizedError();
  }
}

export async function verifyAccessToken(secret: string, input: { token: string; now: Date }): Promise<number> {
  try {
    const { payload } = await jwtVerify(input.token, toKey(secret), {
      algorithms: [ALGORITHM],
      typ: TOKEN_TYPE,
      maxTokenAge: ACCESS_TOKEN_TTL_SECONDS,
      currentDate: input.now,
      requiredClaims: REQUIRED_CLAIMS,
    });
    assertLifetimeWithinTtl(payload);
    return parseUserId(payload.sub);
  } catch {
    throw new UnauthorizedError();
  }
}
