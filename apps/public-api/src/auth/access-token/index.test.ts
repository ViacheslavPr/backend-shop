import { CompactSign, SignJWT, UnsecuredJWT, base64url, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { ACCESS_TOKEN_TTL_SECONDS, signAccessToken, verifyAccessToken } from './index.ts';
import { UnauthorizedError } from '@orders/core/http';
import { INT4_MAX } from '@orders/contracts';
import { MS_PER_SECOND } from '@orders/core';
import { SECONDS_PER_DAY, SECONDS_PER_HOUR } from '@orders/core/testing';
import { OTHER_SECRET, TEST_NOW } from '../../testing/build-test-app/index.ts';

const SECRET = 'access-token-secret-access-token-secret';
const NOW = TEST_NOW;
const IAT = Math.floor(NOW.getTime() / MS_PER_SECOND);
const encoder = new TextEncoder();

function key(secret: string): Uint8Array {
  return encoder.encode(secret);
}

function secondsAfter(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * MS_PER_SECOND);
}

async function signRaw(
  payload: Readonly<Record<string, unknown>>,
  options: { readonly secret?: string; readonly alg?: 'HS256' | 'HS512'; readonly typ?: string } = {},
): Promise<string> {
  const { secret = SECRET, alg = 'HS256', typ = 'JWT' } = options;
  return new CompactSign(encoder.encode(JSON.stringify(payload))).setProtectedHeader({ alg, typ }).sign(key(secret));
}

function validPayload(sub: unknown = '7'): Record<string, unknown> {
  return { sub, iat: IAT, exp: IAT + ACCESS_TOKEN_TTL_SECONDS };
}

describe('ACCESS_TOKEN_TTL_SECONDS', () => {
  it('is 900 (15 minutes)', () => {
    expect(ACCESS_TOKEN_TTL_SECONDS).toBe(900);
  });
});

describe('signAccessToken', () => {
  it('produces a protected header of exactly { alg: HS256, typ: JWT }', async () => {
    const token = await signAccessToken(SECRET, { userId: 42, now: NOW });

    expect(decodeProtectedHeader(token)).toEqual({ alg: 'HS256', typ: 'JWT' });
  });

  it('produces a payload of exactly { sub, iat, exp }', async () => {
    const token = await signAccessToken(SECRET, { userId: 42, now: NOW });

    expect(decodeJwt(token)).toEqual({ sub: '42', iat: 1_796_810_400, exp: 1_796_810_400 + ACCESS_TOKEN_TTL_SECONDS });
  });

  it('floors iat to whole seconds when now has 999 ms', async () => {
    const now = new Date('2026-12-09T10:00:00.999Z');

    const token = await signAccessToken(SECRET, { userId: 1, now });

    expect(decodeJwt(token)).toEqual({ sub: '1', iat: 1_796_810_400, exp: 1_796_810_400 + ACCESS_TOKEN_TTL_SECONDS });
  });

  it('is signed with the given secret (independent jose verification)', async () => {
    const token = await signAccessToken(SECRET, { userId: 5, now: NOW });

    const verified = await jwtVerify(token, key(SECRET), { algorithms: ['HS256'], currentDate: NOW });

    expect(verified.payload.sub).toBe('5');
    await expect(
      jwtVerify(token, key(OTHER_SECRET), { algorithms: ['HS256'], currentDate: NOW }),
    ).rejects.toHaveProperty('code', 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED');
  });
});

describe('verifyAccessToken', () => {
  it('returns the userId of a token it signed (round trip)', async () => {
    const token = await signAccessToken(SECRET, { userId: 123, now: NOW });

    expect(await verifyAccessToken(SECRET, { token, now: NOW })).toBe(123);
  });

  it('accepts sub 2147483647 (int4 max boundary)', async () => {
    const token = await signRaw(validPayload(String(INT4_MAX)));

    expect(await verifyAccessToken(SECRET, { token, now: NOW })).toBe(INT4_MAX);
  });

  it('accepts a token one second before exp (iat + 899 s)', async () => {
    const token = await signAccessToken(SECRET, { userId: 9, now: NOW });

    expect(await verifyAccessToken(SECRET, { token, now: secondsAfter(NOW, ACCESS_TOKEN_TTL_SECONDS - 1) })).toBe(9);
  });

  it('rejects a token exactly at exp (iat + 900 s)', async () => {
    const token = await signAccessToken(SECRET, { userId: 9, now: NOW });

    await expect(
      verifyAccessToken(SECRET, { token, now: secondsAfter(NOW, ACCESS_TOKEN_TTL_SECONDS) }),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rejects a token long after exp', async () => {
    const token = await signAccessToken(SECRET, { userId: 9, now: NOW });

    await expect(verifyAccessToken(SECRET, { token, now: secondsAfter(NOW, SECONDS_PER_DAY) })).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  describe('rejections (always UnauthorizedError)', () => {
    async function validToken(): Promise<string> {
      return signAccessToken(SECRET, { userId: 7, now: NOW });
    }

    async function tamperedPayload(): Promise<string> {
      const [header, , signature] = (await validToken()).split('.');
      const forged = base64url.encode(encoder.encode(JSON.stringify(validPayload('8'))));
      return `${header}.${forged}.${signature}`;
    }

    const cases: ReadonlyArray<readonly [string, () => Promise<string>]> = [
      ['a foreign secret', () => signRaw(validPayload(), { secret: OTHER_SECRET })],
      ['a modified payload with the original signature', tamperedPayload],
      ['HS512 signed with the same secret', () => signRaw(validPayload(), { alg: 'HS512' })],
      [
        'alg none (UnsecuredJWT)',
        async () => new UnsecuredJWT({ iat: IAT, exp: IAT + ACCESS_TOKEN_TTL_SECONDS }).setSubject('7').encode(),
      ],
      ['a missing exp', () => signRaw({ sub: '7', iat: IAT })],
      ['a missing sub', () => signRaw({ iat: IAT, exp: IAT + ACCESS_TOKEN_TTL_SECONDS })],
      ['a missing iat', () => signRaw({ sub: '7', exp: IAT + ACCESS_TOKEN_TTL_SECONDS })],
      ['a numeric sub', () => signRaw(validPayload(7))],
      ["sub '0'", () => signRaw(validPayload('0'))],
      ["sub '01'", () => signRaw(validPayload('01'))],
      ["sub '-1'", () => signRaw(validPayload('-1'))],
      ["sub 'abc'", () => signRaw(validPayload('abc'))],
      ["sub '2147483648' (int4 max + 1)", () => signRaw(validPayload(String(INT4_MAX + 1)))],
      ["sub ''", () => signRaw(validPayload(''))],
      ["sub ' 7'", () => signRaw(validPayload(' 7'))],
      ["typ 'at+jwt'", () => signRaw(validPayload(), { typ: 'at+jwt' })],
      [
        'an iat 60 s in the future',
        () => signRaw({ sub: '7', iat: IAT + 60, exp: IAT + 60 + ACCESS_TOKEN_TTL_SECONDS }),
      ],
      [
        'an iat 1 hour in the future',
        () =>
          signRaw({ sub: '7', iat: IAT + SECONDS_PER_HOUR, exp: IAT + SECONDS_PER_HOUR + ACCESS_TOKEN_TTL_SECONDS }),
      ],
      [
        'a lifetime of 901 s (exp = iat + 901)',
        () => signRaw({ sub: '7', iat: IAT, exp: IAT + ACCESS_TOKEN_TTL_SECONDS + 1 }),
      ],
      ['a lifetime of one day', () => signRaw({ sub: '7', iat: IAT, exp: IAT + SECONDS_PER_DAY })],
      ['garbage a.b.c', async () => 'a.b.c'],
      ['an empty string', async () => ''],
      ['not a JWT at all', async () => 'not-a-jwt'],
    ];

    it.each(cases)('rejects %s', async (_name, build) => {
      const token = await build();

      await expect(verifyAccessToken(SECRET, { token, now: NOW })).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it('rejects a valid token when verified with another secret', async () => {
      const token = await validToken();

      await expect(verifyAccessToken(OTHER_SECRET, { token, now: NOW })).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it('accepts a lifetime of exactly 900 s (boundary next to the rejected 901 s)', async () => {
      const token = await signRaw({ sub: '7', iat: IAT, exp: IAT + ACCESS_TOKEN_TTL_SECONDS });

      expect(await verifyAccessToken(SECRET, { token, now: NOW })).toBe(7);
    });

    it('accepts an iat equal to now (boundary next to the rejected future iat)', async () => {
      const token = await signRaw({ sub: '7', iat: IAT, exp: IAT + ACCESS_TOKEN_TTL_SECONDS });

      expect(await verifyAccessToken(SECRET, { token, now: secondsAfter(NOW, 0) })).toBe(7);
    });

    it('throws the same error for an expired token and for a bad signature (no reason leak)', async () => {
      const expired = await signAccessToken(SECRET, { userId: 7, now: NOW });
      const forged = await signRaw(validPayload(), { secret: OTHER_SECRET });

      const expiredFailure = await verifyAccessToken(SECRET, {
        token: expired,
        now: secondsAfter(NOW, ACCESS_TOKEN_TTL_SECONDS),
      }).catch((error: unknown) => error);
      const forgedFailure = await verifyAccessToken(SECRET, { token: forged, now: NOW }).catch(
        (error: unknown) => error,
      );

      expect(expiredFailure).toEqual(new UnauthorizedError());
      expect(forgedFailure).toEqual(new UnauthorizedError());
      expect(expiredFailure).toBeInstanceOf(UnauthorizedError);
      expect(forgedFailure).toBeInstanceOf(UnauthorizedError);
      expect(expiredFailure).toHaveProperty('message', new UnauthorizedError().message);
      expect(forgedFailure).toHaveProperty('message', new UnauthorizedError().message);
      expect(expiredFailure instanceof Error ? expiredFailure.cause : 'not an Error').toBeUndefined();
      expect(forgedFailure instanceof Error ? forgedFailure.cause : 'not an Error').toBeUndefined();
    });

    it('rejects an otherwise valid token whose exp is already past, signed via SignJWT', async () => {
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject('7')
        .setIssuedAt(IAT - 1000)
        .setExpirationTime(IAT - 100)
        .sign(key(SECRET));

      await expect(verifyAccessToken(SECRET, { token, now: NOW })).rejects.toBeInstanceOf(UnauthorizedError);
    });
  });
});

describe('multibyte secret', () => {
  // Non-ASCII on purpose: a multibyte secret proves the HMAC key is its UTF-8 bytes, not its characters.
  const CYRILLIC_SECRET = 'секретный-ключ-для-подписи-токенов';

  it('has more than 32 bytes so the test exercises encoding, not length', () => {
    expect(Buffer.byteLength(CYRILLIC_SECRET, 'utf8')).toBeGreaterThan(CYRILLIC_SECRET.length);
  });

  it('signs and verifies a token round trip', async () => {
    const token = await signAccessToken(CYRILLIC_SECRET, { userId: 11, now: NOW });

    expect(await verifyAccessToken(CYRILLIC_SECRET, { token, now: NOW })).toBe(11);
  });

  it('signs with the key bytes Buffer.from(secret, "utf8")', async () => {
    const token = await signAccessToken(CYRILLIC_SECRET, { userId: 11, now: NOW });

    const verified = await jwtVerify(token, Buffer.from(CYRILLIC_SECRET, 'utf8'), {
      algorithms: ['HS256'],
      currentDate: NOW,
    });

    expect(verified.payload.sub).toBe('11');
  });

  it('verifies a token signed independently with Buffer.from(secret, "utf8")', async () => {
    const token = await signRaw(validPayload('12'), { secret: CYRILLIC_SECRET });

    expect(await verifyAccessToken(CYRILLIC_SECRET, { token, now: NOW })).toBe(12);
  });
});

describe('UnauthorizedError', () => {
  it('is an Error named UnauthorizedError', () => {
    const error = new UnauthorizedError();

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('UnauthorizedError');
  });
});
