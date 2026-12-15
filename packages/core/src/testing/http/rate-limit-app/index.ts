import { UnauthorizedError } from '../../../platform/http/errors/unauthorized-error/index.ts';
import { TEST_ROUTE_PREFIX } from '../../openapi/openapi-guard/index.ts';
import { buildTestApp } from '../test-app/index.ts';
import { RATE_LIMIT_WINDOW_MS } from '../../../platform/http/app/rate-limit/index.ts';
import type { RateLimit, RateLimitOptions } from '../../../platform/http/types.ts';
import type { RateLimitTestAppOptions, TestApp } from '../../types.ts';

/** Limited by the global bucket. */
export const LIMITED_URL = `${TEST_ROUTE_PREFIX}/limited`;
export const OTHER_LIMITED_URL = `${TEST_ROUTE_PREFIX}/other`;
/** The two routes of the credentials bucket. */
export const LOGIN_URL = `${TEST_ROUTE_PREFIX}/login`;
export const REGISTER_URL = `${TEST_ROUTE_PREFIX}/register`;
export const CREDENTIALS_BUCKET = 'credentials';
/** The remoteAddress app.inject gives a request that names none. */
export const INJECT_CLIENT_IP = '127.0.0.1';
/** A proxy address from the documentation range (RFC 5737): never a real client. */
export const TEST_PROXY_IP = '192.0.2.10';
/** A GET route with a bucket of its own (the credentials limit): Fastify serves HEAD for it too. */
export const SEARCH_URL = `${TEST_ROUTE_PREFIX}/search`;
export const SEARCH_BUCKET = 'search';
/** Exempt with everything under it. */
export const EXEMPT_PATH = `${TEST_ROUTE_PREFIX}/docs`;
export const UNDER_EXEMPT_URL = `${EXEMPT_PATH}/static/page`;
/** A path that only starts like the exempt one: not under it, so limited. */
export const BESIDE_EXEMPT_URL = `${EXEMPT_PATH}-not`;
/** Inside a scope whose onRequest hook refuses every request, as the apps' auth hooks do. */
export const GUARDED_URL = `${TEST_ROUTE_PREFIX}/guarded`;

/**
 * The limit the apps' test factories give every bucket unless a test sets its own: far above what a whole test file
 * sends in one window, so the suites that are not about rate limits are never throttled.
 */
export const TEST_UNTHROTTLED_RATE_LIMIT: RateLimit = { max: 100_000, windowMs: RATE_LIMIT_WINDOW_MS };

export const OK_BODY = { ok: true } as const;

function rateLimitOptionsOf(options: RateLimitTestAppOptions): RateLimitOptions {
  return {
    redis: options.redis,
    global: options.global,
    buckets: [
      { name: CREDENTIALS_BUCKET, limit: options.credentials, routes: [`POST ${LOGIN_URL}`, `POST ${REGISTER_URL}`] },
      { name: SEARCH_BUCKET, limit: options.credentials, routes: [`GET ${SEARCH_URL}`] },
    ],
    exemptPaths: [EXEMPT_PATH],
  };
}

/** createHttpApp with the given limits on the test routes above; the caller awaits app.ready(). */
export function buildRateLimitTestApp(options: RateLimitTestAppOptions): TestApp {
  const testApp = buildTestApp(undefined, { rateLimit: rateLimitOptionsOf(options), trustProxy: options.trustProxy });
  const { app } = testApp;
  for (const url of [LIMITED_URL, OTHER_LIMITED_URL, EXEMPT_PATH, UNDER_EXEMPT_URL, BESIDE_EXEMPT_URL, SEARCH_URL]) {
    app.get(url, async () => OK_BODY);
  }
  for (const url of [LOGIN_URL, REGISTER_URL]) {
    app.post(url, async () => OK_BODY);
  }
  void app.register(async (scope) => {
    scope.addHook('onRequest', async () => {
      throw new UnauthorizedError();
    });
    scope.get(GUARDED_URL, async () => OK_BODY);
  });
  return testApp;
}
