import { REFRESH_TOKEN_BYTES } from '../../modules/auth/repositories/refresh-token/index.ts';

const BASE64_BITS_PER_CHAR = 6;
const BITS_PER_BYTE = 8;

/** A raw refresh token as issued: REFRESH_TOKEN_BYTES of unpadded base64url (32 bytes → 43 characters). */
export const RAW_REFRESH_TOKEN = new RegExp(
  `^[A-Za-z0-9_-]{${String(Math.ceil((REFRESH_TOKEN_BYTES * BITS_PER_BYTE) / BASE64_BITS_PER_CHAR))}}$`,
);
