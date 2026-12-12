import { createHash, timingSafeEqual } from 'node:crypto';

export function digestApiKey(key: string): Buffer {
  return createHash('sha256').update(key, 'utf8').digest();
}

// Both sides are 32-byte digests, so timingSafeEqual never throws and the key length does not leak.
export function isApiKeyValid(provided: unknown, expectedDigest: Buffer): boolean {
  if (typeof provided !== 'string' || provided === '') return false;
  return timingSafeEqual(digestApiKey(provided), expectedDigest);
}
