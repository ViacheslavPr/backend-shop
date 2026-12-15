import type { onRequestAsyncHookHandler } from 'fastify';
import { API_KEY_HEADER } from '@orders/contracts';
import { UnauthorizedError } from '@orders/core/http';
import { isApiKeyValid } from '../api-key/index.ts';

// RFC 9110 §11.6.1: a 401 names the scheme and the header that carries the key.
export const API_KEY_CHALLENGE = `ApiKey header="${API_KEY_HEADER}"`;

export function requireApiKey(expectedDigest: Buffer): onRequestAsyncHookHandler {
  return async (request) => {
    if (!isApiKeyValid(request.headers[API_KEY_HEADER], expectedDigest)) throw new UnauthorizedError(API_KEY_CHALLENGE);
  };
}
