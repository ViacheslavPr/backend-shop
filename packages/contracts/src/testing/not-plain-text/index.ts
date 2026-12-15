/**
 * Inputs `plainText` refuses, each with an inner character a field must never hold: U+0000 (PostgreSQL text cannot
 * store it), other C0 controls and DEL, and lone surrogates (not well-formed UTF-16). Used inside a valid value.
 */
export const NOT_PLAIN_TEXT = [
  ['U+0000', 'A\u0000B'],
  ['a tab', 'A\tB'],
  ['DEL (U+007F)', 'A\u007FB'],
  ['a lone high surrogate', 'A\uD800B'],
  ['a lone low surrogate', 'A\uDC00B'],
] as const;
