import type { onRequestHookHandler } from 'fastify';
import { UnauthorizedError } from '@orders/http-kit';
import { isApiKeyValid } from './api-key.ts';

export function requireApiKey(expectedDigest: Buffer): onRequestHookHandler {
  return async (request) => {
    if (!isApiKeyValid(request.headers['x-api-key'], expectedDigest)) throw new UnauthorizedError();
  };
}
