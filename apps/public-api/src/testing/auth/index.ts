import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@orders/core';
import { TOKEN_TYPE_BEARER, TokenResponse } from '@orders/contracts';
import { JSON_CONTENT_TYPE } from '@orders/core/testing';

export interface AuthedUser {
  readonly id: number;
  readonly email: string;
  readonly accessToken: string;
}

/** A valid user id no test ever inserts: a signed token for it names a user that does not exist. */
export const NEVER_EXISTED_USER_ID = 2_000_000_000;

/** The password every user registered through the test helper has. */
export const TEST_PASSWORD = 'correct horse battery';

// Registers a user through POST /auth/register and resolves the id from the database.
export async function registerUser(app: FastifyInstance, prisma: PrismaClient, email: string): Promise<AuthedUser> {
  const response = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: JSON.stringify({ email, name: 'Test User', password: TEST_PASSWORD }),
    headers: { 'content-type': JSON_CONTENT_TYPE },
  });
  if (response.statusCode !== 201) {
    throw new Error(`register failed with ${response.statusCode}: ${response.body}`);
  }
  const tokens = TokenResponse.parse(response.json());
  const row = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { id: row.id, email, accessToken: tokens.accessToken };
}

/** The Authorization header value for an access token. */
export function bearerAuthorization(token: string): string {
  return `${TOKEN_TYPE_BEARER} ${token}`;
}
