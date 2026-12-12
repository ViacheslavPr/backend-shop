import { z } from 'zod';
import { IsoDateTime } from '../shared/limits/index.ts';

export const MAX_USER_NAME_LENGTH = 200;
const MIN_NEW_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;
const MAX_REFRESH_TOKEN_LENGTH = 512;
/** Length is counted on the NFC form, so the two spellings of one password get the same limits and the same hash input. */
export const PASSWORD_NORMAL_FORM = 'NFC';
/** The token type of every issued access token, and the scheme of the Authorization header that carries it (RFC 6750). */
export const TOKEN_TYPE_BEARER = 'Bearer';

export const Email = z.string().trim().toLowerCase().pipe(z.email());
export type Email = z.infer<typeof Email>;

const RefreshToken = z.string().min(1).max(MAX_REFRESH_TOKEN_LENGTH);

export const RegisterRequest = z.object({
  email: Email,
  name: z.string().trim().min(1).max(MAX_USER_NAME_LENGTH),
  password: z.string().normalize(PASSWORD_NORMAL_FORM).min(MIN_NEW_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
});
export type RegisterRequest = z.infer<typeof RegisterRequest>;

export const LoginRequest = z.object({
  email: Email,
  password: z.string().normalize(PASSWORD_NORMAL_FORM).min(1).max(MAX_PASSWORD_LENGTH),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const RefreshRequest = z.object({ refreshToken: RefreshToken });
export type RefreshRequest = z.infer<typeof RefreshRequest>;

export const LogoutRequest = z.object({ refreshToken: RefreshToken });
export type LogoutRequest = z.infer<typeof LogoutRequest>;

export const TokenResponse = z.object({
  accessToken: z.string(),
  tokenType: z.literal(TOKEN_TYPE_BEARER),
  expiresIn: z.int().positive(),
  refreshToken: z.string(),
  refreshExpiresAt: IsoDateTime,
});
export type TokenResponse = z.infer<typeof TokenResponse>;
