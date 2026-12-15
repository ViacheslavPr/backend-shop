import { z } from 'zod';

// C0 controls (U+0000-U+001F), DEL (U+007F) and, with the u flag, any lone surrogate (\p{Cs}: a surrogate that is not
// half of a pair). PostgreSQL text cannot hold U+0000 (SQLSTATE 22021, a 500 before this check); a lone surrogate is
// not well-formed UTF-16 and would be stored as U+FFFD, silently changed; no control character belongs in a name, an
// e-mail address or a typed password.
// oxlint-disable-next-line eslint/no-control-regex -- matching control characters is this pattern's whole purpose
const NOT_PLAIN_TEXT_CHARACTER = /[\u0000-\u001F\u007F\p{Cs}]/u;

/** The rule `plainText` applies, as the OpenAPI descriptions and the issue message state it. */
export const PLAIN_TEXT_RULE = 'no control characters or unpaired surrogates';

/** Text check: no C0 control character, no DEL and no lone surrogate (Zod issue code `custom`). */
export const plainText = z.refine<string>((value) => !NOT_PLAIN_TEXT_CHARACTER.test(value), {
  message: `Must contain ${PLAIN_TEXT_RULE}`,
});
