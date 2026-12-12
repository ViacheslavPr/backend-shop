import type { onRequestHookHandler } from 'fastify';
import { UnauthorizedError } from '@orders/core/http';
import { isApiKeyValid } from '../api-key/index.ts';

/** The request header that carries the service key (lower case: node lower-cases incoming header names). */
const API_KEY_HEADER = 'x-api-key';
// RFC 9110 §11.6.1: a 401 names the scheme and the header that carries the key.
const API_KEY_CHALLENGE = `ApiKey header="${API_KEY_HEADER}"`;

export function requireApiKey(expectedDigest: Buffer): onRequestHookHandler {
  return async (request) => {
    if (!isApiKeyValid(request.headers[API_KEY_HEADER], expectedDigest)) throw new UnauthorizedError(API_KEY_CHALLENGE);
  };
}
