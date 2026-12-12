export const TEST_API_KEY = 'test-private-api-key-0123456789-abcdef';

/**
 * The challenge every 401 of the key guard must carry (RFC 9110 §11.6.1: the scheme and the header that carries the
 * key). Written out as a literal on purpose: it is the expected value from the spec, not derived from the code.
 */
export const EXPECTED_API_KEY_CHALLENGE = 'ApiKey header="x-api-key"';
