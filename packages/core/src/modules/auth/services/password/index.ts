import { hash, verify } from '@node-rs/argon2';
import { PASSWORD_NORMAL_FORM } from '@orders/contracts';

/**
 * argon2id hash (library defaults) of a random throwaway string. Verifying against it for an unknown email
 * costs the same as a real check, so response time does not reveal whether the email is registered.
 */
export const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$4RJyrIEUPKtu0o0jSTpU/w$K45j7EGINV6bjKG/qB/gWA+1eZiT3RFg8PYUkZawkNs';

/** The code @node-rs/argon2 rejects with when the stored string is not a decodable PHC hash. */
const UNDECODABLE_HASH_CODE = 'InvalidArg';

/** argon2id with the library defaults; the salt is random, so equal passwords give different hashes. */
export async function hashPassword(password: string): Promise<string> {
  return hash(normalizePassword(password));
}

/** Whether `password` matches `passwordHash`; a hash that cannot be decoded (legacy marker) matches nothing. */
export async function isPasswordValid(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, normalizePassword(password));
  } catch (error: unknown) {
    return treatUndecodableHashAsMismatch(error);
  }
}

// The same visible password can arrive as composed (NFC) or decomposed (NFD) code points depending on the client.
function normalizePassword(password: string): string {
  return password.normalize(PASSWORD_NORMAL_FORM);
}

function treatUndecodableHashAsMismatch(error: unknown): false {
  if (!isUndecodableHashError(error)) {
    throw error;
  }
  return false;
}

function isUndecodableHashError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === UNDECODABLE_HASH_CODE;
}
