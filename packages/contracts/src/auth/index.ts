import { z } from 'zod';
import { IsoDateTime } from '../shared/limits/index.ts';
import { PLAIN_TEXT_RULE, plainText } from '../shared/text/index.ts';

/** RFC 5321: a forward-path holds at most 256 octets, two of them the angle brackets. */
export const MAX_EMAIL_LENGTH = 254;
export const MAX_USER_NAME_LENGTH = 200;
export const MIN_NEW_PASSWORD_LENGTH = 12;
export const MIN_LOGIN_PASSWORD_LENGTH = 1;
export const MAX_PASSWORD_LENGTH = 128;
const MAX_REFRESH_TOKEN_LENGTH = 512;
/** Length is counted on the NFC form, so the two spellings of one password get the same limits and the same hash input. */
export const PASSWORD_NORMAL_FORM = 'NFC';
/** The token type of every issued access token, and the scheme of the Authorization header that carries it (RFC 6750). */
export const TOKEN_TYPE_BEARER = 'Bearer';

const EMAIL_EXAMPLES = ['buyer@example.com'];
const EMAIL_NORMALIZATION = 'E-mail address; surrounding spaces are trimmed and letters lower-cased before use';

/**
 * An e-mail address as a login takes it: normalized, then a valid address. No length or plain-text rule: a login only
 * looks the address up, and accounts registered before NewEmail's rules must still match.
 */
export const Email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email())
  .meta({ description: EMAIL_NORMALIZATION, format: 'email', examples: EMAIL_EXAMPLES });
export type Email = z.infer<typeof Email>;

// The pipe keeps the bound out of the input JSON schema: the limit applies after trimming, so it is an x- field.
/** An e-mail address a new account is stored with: Email's rules, at most MAX_EMAIL_LENGTH characters, plain text. */
export const NewEmail = z
  .string()
  .trim()
  .toLowerCase()
  .check(plainText)
  .pipe(z.email().max(MAX_EMAIL_LENGTH))
  .meta({
    description: `${EMAIL_NORMALIZATION}; at most ${String(MAX_EMAIL_LENGTH)} characters after trimming (x-maxLength); ${PLAIN_TEXT_RULE}.`,
    format: 'email',
    'x-maxLength': MAX_EMAIL_LENGTH,
    examples: EMAIL_EXAMPLES,
  });
export type NewEmail = z.infer<typeof NewEmail>;

function passwordBounds(minLength: number): string {
  return `${String(minLength)}-${String(MAX_PASSWORD_LENGTH)} UTF-16 code units (String.length), counted after NFC normalization (x-minLength / x-maxLength)`;
}

// The pipe keeps the bounds out of the input JSON schema: JSON Schema would count code points as sent, while the
// bounds apply to the NFC form, which may be shorter (a decomposed "é" is two code points, one after NFC).
function password(input: z.ZodString, minLength: number, description: string): z.ZodType<string> {
  return input
    .pipe(z.string().normalize(PASSWORD_NORMAL_FORM).min(minLength).max(MAX_PASSWORD_LENGTH))
    .meta({ description, 'x-minLength': minLength, 'x-maxLength': MAX_PASSWORD_LENGTH });
}

/** A new password is hashed and kept, so it must be plain text. */
const NewPassword = password(
  z.string().check(plainText),
  MIN_NEW_PASSWORD_LENGTH,
  `${passwordBounds(MIN_NEW_PASSWORD_LENGTH)}; ${PLAIN_TEXT_RULE}.`,
);

/** A login password is only verified, never stored: registration accepted control characters before, so they pass. */
const LoginPassword = password(z.string(), MIN_LOGIN_PASSWORD_LENGTH, `${passwordBounds(MIN_LOGIN_PASSWORD_LENGTH)}.`);

const RefreshToken = z
  .string()
  .min(1)
  .max(MAX_REFRESH_TOKEN_LENGTH)
  .meta({ description: 'Opaque refresh token from a TokenResponse' });

export const RegisterRequest = z
  .object({
    email: NewEmail,
    name: z
      .string()
      .trim()
      .check(plainText)
      .min(1)
      .max(MAX_USER_NAME_LENGTH)
      .meta({ description: `Surrounding spaces are trimmed; ${PLAIN_TEXT_RULE}.` }),
    password: NewPassword,
  })
  .meta({
    id: 'RegisterRequest',
    description: 'A new account. The password length is counted on its NFC form.',
    examples: [{ email: 'buyer@example.com', name: 'Ada Buyer', password: 'correct horse battery' }],
  });
export type RegisterRequest = z.infer<typeof RegisterRequest>;

export const LoginRequest = z
  .object({
    email: Email,
    password: LoginPassword,
  })
  .meta({
    id: 'LoginRequest',
    description: 'Credentials of an existing account.',
    examples: [{ email: 'buyer@example.com', password: 'correct horse battery' }],
  });
export type LoginRequest = z.infer<typeof LoginRequest>;

export const RefreshRequest = z.object({ refreshToken: RefreshToken }).meta({
  id: 'RefreshRequest',
  description: 'Rotates a refresh token: the given token is spent and a new pair is issued.',
  examples: [{ refreshToken: 'q3v1bW5vcGFxdWUtcmVmcmVzaC10b2tlbg' }],
});
export type RefreshRequest = z.infer<typeof RefreshRequest>;

export const LogoutRequest = z.object({ refreshToken: RefreshToken }).meta({
  id: 'LogoutRequest',
  description: 'Revokes the session the refresh token belongs to.',
  examples: [{ refreshToken: 'q3v1bW5vcGFxdWUtcmVmcmVzaC10b2tlbg' }],
});
export type LogoutRequest = z.infer<typeof LogoutRequest>;

export const TokenResponse = z
  .object({
    accessToken: z.string(),
    tokenType: z.literal(TOKEN_TYPE_BEARER),
    expiresIn: z.int().positive(),
    refreshToken: z.string(),
    refreshExpiresAt: IsoDateTime,
  })
  .meta({
    id: 'TokenResponse',
    description:
      'An access token (JWT, sent as `Authorization: Bearer <accessToken>`) and a refresh token; `expiresIn` is in seconds.',
    examples: [
      {
        accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiJ9.c2lnbmF0dXJl',
        tokenType: TOKEN_TYPE_BEARER,
        expiresIn: 900,
        refreshToken: 'q3v1bW5vcGFxdWUtcmVmcmVzaC10b2tlbg',
        refreshExpiresAt: '2026-12-13T10:15:30.000Z',
      },
    ],
  });
export type TokenResponse = z.infer<typeof TokenResponse>;
