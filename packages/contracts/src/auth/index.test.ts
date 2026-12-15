import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  Email,
  LoginRequest,
  NewEmail,
  PASSWORD_NORMAL_FORM,
  LogoutRequest,
  RefreshRequest,
  RegisterRequest,
  TOKEN_TYPE_BEARER,
  TokenResponse,
} from '../index.ts';
import { z } from 'zod';
import { MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, MIN_LOGIN_PASSWORD_LENGTH, MIN_NEW_PASSWORD_LENGTH } from './index.ts';
import { INT4_MAX } from '../shared/limits/index.ts';
import { issuesOf, parseOk, str } from '../testing/issues/index.ts';
import { NOT_PLAIN_TEXT } from '../testing/not-plain-text/index.ts';

const VALID_REGISTER = { email: 'anna@example.com', name: 'Anna', password: 'correct-horse-1' } as const;
const VALID_LOGIN = { email: 'anna@example.com', password: 'x' } as const;
const EMAIL_DOMAIN = '@example.com';
/** A valid address of exactly `length` characters. */
function emailOf(length: number): string {
  return `${str(length - EMAIL_DOMAIN.length)}${EMAIL_DOMAIN}`;
}
const VALID_TOKENS = {
  accessToken: 'header.payload.signature',
  tokenType: TOKEN_TYPE_BEARER,
  expiresIn: 900,
  refreshToken: 'r3fr3sh-t0k3n',
  refreshExpiresAt: '2027-01-08T10:00:00.000Z',
} as const;

describe('Email', () => {
  it('normalizes "  Anna@Example.COM " to "anna@example.com" (trim, then lowercase)', () => {
    // Arrange
    const input = '  Anna@Example.COM ';

    // Act
    const email = parseOk(Email, input);

    // Assert
    expect(email).toBe('anna@example.com');
  });

  it.each([
    ['tab/newline padding', '\tBoris@Example.org\n', 'boris@example.org'],
    ['already normalized', 'boris@example.org', 'boris@example.org'],
    ['plus addressing kept', 'Boris+Orders@Example.org', 'boris+orders@example.org'],
  ])('normalizes %s', (_case, input, expected) => {
    expect(parseOk(Email, input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['no @', 'anna.example.com'],
    ['no domain', 'anna@'],
    ['no local part', '@example.com'],
    ['inner space', 'an na@example.com'],
    ['two @', 'anna@@example.com'],
  ])('rejects %s as an invalid email format', (_case, input) => {
    expect(issuesOf(Email, input)).toEqual([{ code: 'invalid_format', path: [] }]);
  });

  it.each([
    ['number', 42],
    ['null', null],
    ['undefined', undefined],
  ])('rejects a non-string (%s) with invalid_type', (_case, input) => {
    expect(issuesOf(Email, input)).toEqual([{ code: 'invalid_type', path: [] }]);
  });

  it.each([
    ['255 characters', emailOf(MAX_EMAIL_LENGTH + 1)],
    ['8000 characters', emailOf(8000)],
  ])(
    'accepts an address of %s: a login only looks it up, so accounts from before the limit still match',
    (_case, email) => {
      expect(parseOk(Email, email)).toBe(email);
    },
  );

  it('infers a string type', () => {
    expectTypeOf<Email>().toEqualTypeOf<string>();
  });
});

describe('NewEmail (registration)', () => {
  it('normalizes like Email: trim, then lowercase', () => {
    expect(parseOk(NewEmail, '  Anna@Example.COM ')).toBe('anna@example.com');
  });

  it('rejects an invalid format like Email', () => {
    expect(issuesOf(NewEmail, 'anna@')).toEqual([{ code: 'invalid_format', path: [] }]);
  });

  it('accepts an address of 254 characters (RFC 5321 maximum)', () => {
    const email = emailOf(MAX_EMAIL_LENGTH);

    expect(parseOk(NewEmail, email)).toBe(email);
  });

  it('accepts 254 characters after trimming padding', () => {
    expect(parseOk(NewEmail, `  ${emailOf(MAX_EMAIL_LENGTH)}  `)).toBe(emailOf(MAX_EMAIL_LENGTH));
  });

  it.each([
    ['255 characters', emailOf(MAX_EMAIL_LENGTH + 1)],
    ['8000 characters (its index row would exceed the btree limit)', emailOf(8000)],
  ])('rejects an address of %s with too_big', (_case, email) => {
    expect(issuesOf(NewEmail, email)).toEqual([{ code: 'too_big', path: [] }]);
  });

  it.each(NOT_PLAIN_TEXT)('rejects an address containing %s with one custom issue', (_case, inner) => {
    expect(issuesOf(NewEmail, `an${inner}na@example.com`)).toEqual([{ code: 'custom', path: [] }]);
  });
});

describe('RegisterRequest', () => {
  it('accepts a valid request and returns normalized email and trimmed name', () => {
    // Arrange
    const input = { email: '  Anna@Example.COM ', name: '  Anna Petrova  ', password: 'correct-horse-1' };

    // Act
    const request = parseOk(RegisterRequest, input);

    // Assert
    expect(request).toEqual({ email: 'anna@example.com', name: 'Anna Petrova', password: 'correct-horse-1' });
  });

  it('never trims or lowercases the password', () => {
    const request = parseOk(RegisterRequest, { ...VALID_REGISTER, password: '  Pass Word 12  ' });

    expect(request.password).toBe('  Pass Word 12  ');
  });

  it.each([
    ['1 char', 'A'],
    ['200 chars', str(200)],
    // Non-ASCII on purpose: two-byte letters show the limit counts characters, not bytes; the emoji name is Unicode.
    ['200 Cyrillic chars', str(200, 'Ж')],
    ['unicode with emoji', 'Анна 🌸'],
    ['200 chars after trimming padding', `  ${str(200)}  `],
  ])('accepts name of %s', (_case, name) => {
    const request = parseOk(RegisterRequest, { ...VALID_REGISTER, name });

    expect(request.name).toBe(name.trim());
  });

  it.each([
    ['empty', '', 'too_small'],
    ['whitespace only', '    ', 'too_small'],
    ['201 chars', str(201), 'too_big'],
    // Non-ASCII on purpose: one two-byte letter over the character limit.
    ['201 Cyrillic chars', str(201, 'Ж'), 'too_big'],
  ])('rejects name that is %s', (_case, name, code) => {
    expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, name })).toEqual([{ code, path: ['name'] }]);
  });

  it.each(NOT_PLAIN_TEXT)('rejects a name containing %s with one custom issue', (_case, inner) => {
    expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, name: `An${inner}na` })).toEqual([
      { code: 'custom', path: ['name'] },
    ]);
  });

  it.each(NOT_PLAIN_TEXT)('rejects a password containing %s with one custom issue', (_case, inner) => {
    expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, password: `correct${inner}horse` })).toEqual([
      { code: 'custom', path: ['password'] },
    ]);
  });

  it.each([
    ['12 chars (min)', str(12)],
    ['128 chars (max)', str(128)],
    ['12 spaces', str(12, ' ')],
  ])('accepts password of %s', (_case, password) => {
    expect(parseOk(RegisterRequest, { ...VALID_REGISTER, password }).password).toBe(password);
  });

  it.each([
    ['empty', '', 'too_small'],
    ['11 chars', str(11), 'too_small'],
    ['129 chars', str(129), 'too_big'],
  ])('rejects password of %s', (_case, password, code) => {
    expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, password })).toEqual([{ code, path: ['password'] }]);
  });

  it('rejects an email of 255 characters at path email (NewEmail)', () => {
    expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, email: emailOf(MAX_EMAIL_LENGTH + 1) })).toEqual([
      { code: 'too_big', path: ['email'] },
    ]);
  });

  it('rejects an invalid email at path email', () => {
    expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, email: 'not-an-email' })).toEqual([
      { code: 'invalid_format', path: ['email'] },
    ]);
  });

  it('reports every missing field of an empty object', () => {
    expect(issuesOf(RegisterRequest, {})).toEqual([
      { code: 'invalid_type', path: ['email'] },
      { code: 'invalid_type', path: ['name'] },
      { code: 'invalid_type', path: ['password'] },
    ]);
  });

  it('reports several violated limits at once', () => {
    expect(issuesOf(RegisterRequest, { email: 'x', name: '', password: str(129) })).toEqual([
      { code: 'invalid_format', path: ['email'] },
      { code: 'too_small', path: ['name'] },
      { code: 'too_big', path: ['password'] },
    ]);
  });
});

describe('LoginRequest', () => {
  it('normalizes the email like RegisterRequest so login matches the registered address', () => {
    const request = parseOk(LoginRequest, { email: '  Anna@Example.COM ', password: 'pw' });

    expect(request).toEqual({ email: 'anna@example.com', password: 'pw' });
  });

  it.each([
    ['1 char (min)', 'x'],
    ['128 chars (max)', str(128)],
    ['shorter than the registration minimum', str(11)],
  ])('accepts password of %s', (_case, password) => {
    expect(parseOk(LoginRequest, { ...VALID_LOGIN, password }).password).toBe(password);
  });

  it.each([
    ['empty', '', 'too_small'],
    ['129 chars', str(129), 'too_big'],
  ])('rejects password of %s', (_case, password, code) => {
    expect(issuesOf(LoginRequest, { ...VALID_LOGIN, password })).toEqual([{ code, path: ['password'] }]);
  });

  it('rejects an invalid email at path email', () => {
    expect(issuesOf(LoginRequest, { ...VALID_LOGIN, email: '' })).toEqual([
      { code: 'invalid_format', path: ['email'] },
    ]);
  });

  // Registration accepted these before the plain-text and length rules; such accounts must still be able to log in.
  it('accepts an email of 255 characters: login only looks it up', () => {
    const email = emailOf(MAX_EMAIL_LENGTH + 1);

    expect(parseOk(LoginRequest, { ...VALID_LOGIN, email })).toEqual({ ...VALID_LOGIN, email });
  });

  it.each(NOT_PLAIN_TEXT)(
    'accepts a password containing %s unchanged: it is only verified, never stored',
    (_case, inner) => {
      const password = `pass${inner}word`;

      expect(parseOk(LoginRequest, { ...VALID_LOGIN, password })).toEqual({ ...VALID_LOGIN, password });
    },
  );
});

/**
 * Password length is counted in UTF-16 code units AFTER NFC normalisation (fixes F6).
 * ACUTE_NFD is "é" decomposed (e + U+0301, 2 units) and composes to ACUTE_NFC (U+00E9, 1 unit).
 * QA is U+0958 (Devanagari qa), a composition exclusion: NFC turns its 1 unit into QA_NFC, 2 units (U+0915 U+093C).
 */
const ACUTE_NFD = 'é';
const ACUTE_NFC = 'é';
const QA = 'क़';
const QA_NFC = 'क़';

describe('password Unicode normalisation (NFC before the length check)', () => {
  it('uses spellings whose raw and NFC lengths differ as the tests assume', () => {
    expect([ACUTE_NFD.length, ACUTE_NFD.normalize(PASSWORD_NORMAL_FORM)]).toEqual([2, ACUTE_NFC]);
    expect([QA.length, QA.normalize(PASSWORD_NORMAL_FORM)]).toEqual([1, QA_NFC]);
    expect(QA_NFC.length).toBe(2);
  });

  describe('RegisterRequest', () => {
    it.each([
      ['12 in NFC, 13 as sent (NFD)', `${str(11)}${ACUTE_NFD}`, `${str(11)}${ACUTE_NFC}`],
      ['128 in NFC, 129 as sent (NFD)', `${str(127)}${ACUTE_NFD}`, `${str(127)}${ACUTE_NFC}`],
      ['128 in NFC, 256 as sent (128 decomposed é)', ACUTE_NFD.repeat(128), ACUTE_NFC.repeat(128)],
      ['12 in NFC, 6 as sent (NFC expands U+0958)', QA.repeat(6), QA_NFC.repeat(6)],
      ['128 in NFC, 127 as sent (NFC expands U+0958)', `${QA}${str(126)}`, `${QA_NFC}${str(126)}`],
    ])('accepts a password %s and returns it NFC-normalised', (_case, password, expected) => {
      // Act
      const request = parseOk(RegisterRequest, { ...VALID_REGISTER, password });

      // Assert
      expect(expected.length).toBeGreaterThanOrEqual(12);
      expect(expected.length).toBeLessThanOrEqual(128);
      expect(request).toEqual({ ...VALID_REGISTER, password: expected });
      expect(request.password).toBe(request.password.normalize(PASSWORD_NORMAL_FORM));
    });

    it.each([
      ['11 in NFC, 12 as sent (NFD)', `${str(10)}${ACUTE_NFD}`, 'too_small'],
      ['11 in NFC, 22 as sent (11 decomposed é)', ACUTE_NFD.repeat(11), 'too_small'],
      ['11 in NFC, 6 as sent (NFC expands U+0958)', `${QA.repeat(5)}${str(1)}`, 'too_small'],
      ['129 in NFC, 130 as sent (NFD)', `${str(128)}${ACUTE_NFD}`, 'too_big'],
      ['129 in NFC, 128 as sent (NFC expands U+0958)', `${QA}${str(127)}`, 'too_big'],
    ])('rejects a password %s', (_case, password, code) => {
      expect(issuesOf(RegisterRequest, { ...VALID_REGISTER, password })).toEqual([{ code, path: ['password'] }]);
    });

    it('returns an already NFC password unchanged (code units, no trimming)', () => {
      const password = `  ${ACUTE_NFC}${str(10)}  `;

      expect(parseOk(RegisterRequest, { ...VALID_REGISTER, password }).password).toBe(password);
    });
  });

  describe('LoginRequest', () => {
    it.each([
      ['1 in NFC, 2 as sent (NFD)', ACUTE_NFD, ACUTE_NFC],
      ['128 in NFC, 129 as sent (NFD)', `${str(127)}${ACUTE_NFD}`, `${str(127)}${ACUTE_NFC}`],
      ['128 in NFC, 256 as sent (128 decomposed é)', ACUTE_NFD.repeat(128), ACUTE_NFC.repeat(128)],
      ['128 in NFC, 127 as sent (NFC expands U+0958)', `${QA}${str(126)}`, `${QA_NFC}${str(126)}`],
    ])('accepts a password %s and returns it NFC-normalised', (_case, password, expected) => {
      // Act
      const request = parseOk(LoginRequest, { ...VALID_LOGIN, password });

      // Assert
      expect(request).toEqual({ ...VALID_LOGIN, password: expected });
      expect(request.password).toBe(request.password.normalize(PASSWORD_NORMAL_FORM));
    });

    it.each([
      ['129 in NFC, 130 as sent (NFD)', `${str(128)}${ACUTE_NFD}`],
      ['129 in NFC, 128 as sent (NFC expands U+0958)', `${QA}${str(127)}`],
    ])('rejects a password %s with too_big', (_case, password) => {
      expect(issuesOf(LoginRequest, { ...VALID_LOGIN, password })).toEqual([{ code: 'too_big', path: ['password'] }]);
    });
  });

  it('gives register and login the same NFC output for the two spellings of one password', () => {
    // Arrange
    const nfd = ACUTE_NFD.repeat(128);
    const nfc = ACUTE_NFC.repeat(128);

    // Act
    const registered = parseOk(RegisterRequest, { ...VALID_REGISTER, password: nfd }).password;
    const loggedIn = parseOk(LoginRequest, { ...VALID_LOGIN, password: nfc }).password;

    // Assert
    expect(registered).toBe(nfc);
    expect(loggedIn).toBe(nfc);
  });
});

describe.each([
  ['RefreshRequest', RefreshRequest],
  ['LogoutRequest', LogoutRequest],
])('%s', (_name, schema) => {
  it.each([
    ['1 char (min)', 'r'],
    ['512 chars (max)', str(512)],
  ])('accepts refreshToken of %s unchanged', (_case, refreshToken) => {
    expect(parseOk(schema, { refreshToken })).toEqual({ refreshToken });
  });

  it.each([
    ['empty', '', 'too_small'],
    ['513 chars', str(513), 'too_big'],
    ['missing', undefined, 'invalid_type'],
    ['a number', 123, 'invalid_type'],
  ])('rejects refreshToken that is %s', (_case, refreshToken, code) => {
    expect(issuesOf(schema, { refreshToken })).toEqual([{ code, path: ['refreshToken'] }]);
  });
});

describe('TokenResponse', () => {
  it('accepts a complete response unchanged', () => {
    expect(parseOk(TokenResponse, VALID_TOKENS)).toEqual(VALID_TOKENS);
  });

  it('infers tokenType as the literal "Bearer"', () => {
    expectTypeOf<TokenResponse['tokenType']>().toEqualTypeOf<typeof TOKEN_TYPE_BEARER>();
  });

  it.each([
    ['1 (min)', 1],
    ['int4 max', INT4_MAX],
  ])('accepts expiresIn of %s', (_case, expiresIn) => {
    expect(parseOk(TokenResponse, { ...VALID_TOKENS, expiresIn }).expiresIn).toBe(expiresIn);
  });

  it.each([
    ['0', 0, 'too_small'],
    ['negative', -900, 'too_small'],
    ['a float', 900.5, 'invalid_type'],
    ['a numeric string', '900', 'invalid_type'],
  ])('rejects expiresIn of %s', (_case, expiresIn, code) => {
    expect(issuesOf(TokenResponse, { ...VALID_TOKENS, expiresIn })).toEqual([{ code, path: ['expiresIn'] }]);
  });

  it.each([['bearer'], ['Basic'], ['']])('rejects tokenType %j', (tokenType) => {
    expect(issuesOf(TokenResponse, { ...VALID_TOKENS, tokenType })).toEqual([
      { code: 'invalid_value', path: ['tokenType'] },
    ]);
  });

  it.each([
    ['date only', '2027-01-08', 'invalid_format'],
    ['not a date', 'tomorrow', 'invalid_format'],
    ['a Date object', new Date('2027-01-08T10:00:00.000Z'), 'invalid_type'],
  ])('rejects refreshExpiresAt as %s', (_case, refreshExpiresAt, code) => {
    expect(issuesOf(TokenResponse, { ...VALID_TOKENS, refreshExpiresAt })).toEqual([
      { code, path: ['refreshExpiresAt'] },
    ]);
  });

  it('reports every missing field of an empty object', () => {
    expect(issuesOf(TokenResponse, {})).toEqual([
      { code: 'invalid_type', path: ['accessToken'] },
      { code: 'invalid_type', path: ['expiresIn'] },
      { code: 'invalid_type', path: ['refreshExpiresAt'] },
      { code: 'invalid_type', path: ['refreshToken'] },
      { code: 'invalid_value', path: ['tokenType'] },
    ]);
  });
});

// JSON Schema counts code points as sent; the server counts them after NFC, so a decomposed password may be longer
// on the wire than MAX_PASSWORD_LENGTH. The wire schema therefore states the bounds as x- fields, not as maxLength.
describe('password bounds in the input JSON schema', () => {
  it.each([
    ['RegisterRequest', RegisterRequest, MIN_NEW_PASSWORD_LENGTH],
    ['LoginRequest', LoginRequest, MIN_LOGIN_PASSWORD_LENGTH],
  ] as const)(
    '%s.password is a string whose NFC bounds are x- fields, never a maxLength the server does not apply',
    (_name, schema, minLength) => {
      const password = z.toJSONSchema(schema.shape.password, { io: 'input' });

      expect(password).toEqual({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'string',
        description: schema.shape.password.meta()?.description,
        'x-minLength': minLength,
        'x-maxLength': MAX_PASSWORD_LENGTH,
      });
    },
  );
});
