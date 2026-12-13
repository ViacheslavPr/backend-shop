import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { registerUserWithSession, revokeRefreshToken, rotateRefreshToken, verifyCredentials } from '@orders/core';
import { LoginRequest, LogoutRequest, RefreshRequest, RegisterRequest } from '@orders/contracts';
import type { TokenResponse } from '@orders/contracts';
import { CREATED, NO_CONTENT, parseRequest } from '@orders/core/http';
import type { PublicAppDeps } from '../../types.ts';
import { signAccessToken } from '../../auth/access-token/index.ts';
import { issueTokens } from '../../auth/issue-tokens/index.ts';
import { toTokenResponse } from '../../auth/token-response/index.ts';

async function register(deps: PublicAppDeps, request: FastifyRequest, reply: FastifyReply): Promise<TokenResponse> {
  const input = parseRequest(RegisterRequest, request.body);
  const now = deps.now();
  const session = await registerUserWithSession(deps, input, now);
  const accessToken = await signAccessToken(deps.jwtSecret, { userId: session.userId, now });
  reply.code(CREATED);
  return toTokenResponse({ accessToken, refreshToken: session.refreshToken, refreshExpiresAt: session.expiresAt });
}

async function login(deps: PublicAppDeps, request: FastifyRequest): Promise<TokenResponse> {
  const input = parseRequest(LoginRequest, request.body);
  const { userId } = await verifyCredentials(deps, input);
  return issueTokens(deps, userId);
}

// The rotated token keeps its family's expiry, so refreshExpiresAt never moves forward.
async function refresh(deps: PublicAppDeps, request: FastifyRequest): Promise<TokenResponse> {
  const { refreshToken } = parseRequest(RefreshRequest, request.body);
  const now = deps.now();
  const rotated = await rotateRefreshToken(deps, { refreshToken, now });
  const accessToken = await signAccessToken(deps.jwtSecret, { userId: rotated.userId, now });
  return toTokenResponse({ accessToken, refreshToken: rotated.refreshToken, refreshExpiresAt: rotated.expiresAt });
}

async function logout(deps: PublicAppDeps, request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const { refreshToken } = parseRequest(LogoutRequest, request.body);
  await revokeRefreshToken(deps, { refreshToken, now: deps.now() });
  return reply.code(NO_CONTENT).send();
}

export function authRoutes(deps: PublicAppDeps): FastifyPluginAsync {
  return async (app) => {
    app.post('/auth/register', async (request, reply) => register(deps, request, reply));
    app.post('/auth/login', async (request) => login(deps, request));
    app.post('/auth/refresh', async (request) => refresh(deps, request));
    app.post('/auth/logout', async (request, reply) => logout(deps, request, reply));
  };
}
