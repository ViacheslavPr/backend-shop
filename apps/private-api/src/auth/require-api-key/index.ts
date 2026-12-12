import type { onRequestHookHandler } from 'fastify';
import { UnauthorizedError } from '@orders/core/http';
import { isApiKeyValid } from '../api-key/index.ts';

export function requireApiKey(expectedDigest: Buffer): onRequestHookHandler {
  return async (request) => {
    if (!isApiKeyValid(request.headers['x-api-key'], expectedDigest)) throw new UnauthorizedError();
  };
}
