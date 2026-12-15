import type { onRequestAsyncHookHandler } from 'fastify';
import { userExists } from '@orders/core';
import { UnauthorizedError } from '@orders/core/http';
import type { PublicAppDeps } from '../../types.ts';
import { authenticate, BEARER_CHALLENGE } from '../authenticate/index.ts';
import { rememberUser } from '../request-user/index.ts';

// JWT first, so a bad token is refused without a database query; then a deleted user gets the same 401.
export function requireUser(deps: Pick<PublicAppDeps, 'prisma' | 'jwtSecret' | 'now'>): onRequestAsyncHookHandler {
  return async (request) => {
    const userId = await authenticate(request, deps);
    if (!(await userExists(deps, userId))) throw new UnauthorizedError(BEARER_CHALLENGE);
    rememberUser(request, userId);
  };
}
