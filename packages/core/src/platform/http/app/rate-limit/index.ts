import fastifyRateLimit, { normalizeIP } from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions, preHandlerAsyncHookHandler } from 'fastify';
import { toLoggableError } from '../../../cache/loggable-error/index.ts';
import { throttledWarn } from '../../../logger/throttled-warn/index.ts';
import { RateLimitedError } from '../../errors/rate-limited-error/index.ts';
import { HEALTH_PATH } from '../health/index.ts';
import { READY_PATH } from '../readiness/index.ts';
import { redisRateLimitStore } from '../rate-limit-store/index.ts';
import type { RateLimit, RateLimitBucket, RateLimitLimiter, RateLimitOptions } from '../../types.ts';
import { MS_PER_MINUTE } from '../../../../shared/time/index.ts';

/** The window of every limit the apps configure: their limits are requests per minute. */
export const RATE_LIMIT_WINDOW_MS = MS_PER_MINUTE;

/** The counter of every routed request that no bucket names. */
export const GLOBAL_BUCKET = 'global';

export const RATE_LIMIT_UNAVAILABLE_MESSAGE = 'rate limit unavailable, serving without a limit';

/** While Redis is down every request fails its count: one warning a minute says so, with how many it skipped. */
const RATE_LIMIT_WARNING_INTERVAL_MS = MS_PER_MINUTE;

// Probes must answer whatever a client did: an orchestrator polling /ready must never be told 429.
const ALWAYS_EXEMPT_PATHS: readonly string[] = [HEALTH_PATH, READY_PATH];

// Fastify answers HEAD of a GET route with that route, so it counts in the bucket of the GET.
const HEAD_AS: Readonly<Record<string, string>> = { HEAD: 'GET' };

function assertPositiveInteger(bucket: string, field: keyof RateLimit, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Rate limit "${bucket}": ${field} must be a positive integer, got ${String(value)}`);
  }
}

function assertLimit(bucket: string, limit: RateLimit): void {
  assertPositiveInteger(bucket, 'max', limit.max);
  assertPositiveInteger(bucket, 'windowMs', limit.windowMs);
}

function firstDuplicate(values: readonly string[]): string | undefined {
  return values.find((value, index) => values.indexOf(value) !== index);
}

/** Throws on a limit that is not a positive integer, a bucket named twice (or "global"), a route in two buckets. */
function assertOptions(options: RateLimitOptions): void {
  const buckets = options.buckets ?? [];
  assertLimit(GLOBAL_BUCKET, options.global);
  buckets.forEach((bucket) => assertLimit(bucket.name, bucket.limit));
  const name = firstDuplicate([GLOBAL_BUCKET, ...buckets.map((bucket) => bucket.name)]);
  if (name !== undefined) {
    throw new Error(`Rate limit bucket "${name}" is named twice`);
  }
  const route = firstDuplicate(buckets.flatMap((bucket) => bucket.routes));
  if (route !== undefined) {
    throw new Error(`Route ${route} is in two rate limit buckets`);
  }
}

// The key names the bucket, so the store keeps one counter per bucket and client (`orders:rate-limit:<bucket>:<ip>`).
// normalizeIP is the plugin's own default: lower case, IPv4-mapped IPv6 as IPv4, an IPv6 address as its /64 network.
function limiterOf(app: FastifyInstance, bucket: string, limit: RateLimit): RateLimitLimiter {
  const handler: preHandlerAsyncHookHandler = app.rateLimit({
    max: limit.max,
    timeWindow: limit.windowMs,
    keyGenerator: (request) => `${bucket}:${normalizeIP(request.ip)}`,
  });
  return async (request, reply) => handler.call(app, request, reply);
}

function bucketLimiters(
  app: FastifyInstance,
  buckets: readonly RateLimitBucket[],
): ReadonlyMap<string, RateLimitLimiter> {
  return new Map(
    buckets.flatMap((bucket) => {
      const limiter = limiterOf(app, bucket.name, bucket.limit);
      return bucket.routes.map((route): [string, RateLimitLimiter] => [route, limiter]);
    }),
  );
}

function isUnder(url: string, path: string): boolean {
  return url === path || url.startsWith(`${path}/`);
}

/**
 * The onRequest hook that picks the bucket of each request. A request no route matched (404) is not counted, as the
 * plugin's own per-route hooks would not count it either.
 */
function selectLimiter(
  app: FastifyInstance,
  options: RateLimitOptions,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  const exemptPaths = [...ALWAYS_EXEMPT_PATHS, ...(options.exemptPaths ?? [])];
  const limiters = bucketLimiters(app, options.buckets ?? []);
  const globalLimiter = limiterOf(app, GLOBAL_BUCKET, options.global);
  return async (request, reply) => {
    const url = request.routeOptions.url;
    if (url === undefined || exemptPaths.some((path) => isUnder(url, path))) {
      return;
    }
    const method = HEAD_AS[request.method] ?? request.method;
    const limiter = limiters.get(`${method} ${url}`) ?? globalLimiter;
    await limiter(request, reply);
  };
}

function routeKeysOf(route: RouteOptions): readonly string[] {
  const methods = Array.isArray(route.method) ? route.method : [route.method];
  return methods.map((method) => `${method} ${route.url}`);
}

/** A bucket route the app never registers would leave its route on the global limit; the app refuses to start. */
function assertBucketRoutesExist(app: FastifyInstance, buckets: readonly RateLimitBucket[]): void {
  const registered = new Set<string>();
  app.addHook('onRoute', (route) => {
    routeKeysOf(route).forEach((key) => registered.add(key));
  });
  app.addHook('onReady', async () => {
    const missing = buckets.flatMap((bucket) =>
      bucket.routes.filter((route) => !registered.has(route)).map((route) => ({ bucket: bucket.name, route })),
    );
    const [first] = missing;
    if (first !== undefined) {
      throw new Error(`Rate limit bucket "${first.bucket}" names ${first.route}, which is no route of the app`);
    }
  });
}

/**
 * Per-client-IP rate limits with @fastify/rate-limit, counted in Redis so every replica shares them. Fails open: when
 * Redis cannot count, the request is served without a limit and a throttled warning is logged. Over the limit the
 * request gets a 429 RATE_LIMITED problem through the app's error handler, with Retry-After and x-ratelimit-*.
 *
 * The limit is a root onRequest hook, added before any route plugin loads: it runs ahead of the auth hooks of the
 * routes' scopes, so a refused credential counts too. A hook the caller adds to the root itself, right after
 * createHttpApp, would run before it: auth hooks belong in the route scopes. Throws on invalid options (see
 * assertOptions); app.ready() rejects when a bucket names a route the app does not register.
 */
export function registerRateLimit(app: FastifyInstance, options: RateLimitOptions): void {
  assertOptions(options);
  assertBucketRoutesExist(app, options.buckets ?? []);
  const warn = throttledWarn(app.log, {
    message: RATE_LIMIT_UNAVAILABLE_MESSAGE,
    intervalMs: RATE_LIMIT_WARNING_INTERVAL_MS,
    now: () => performance.now(),
  });
  void app.register(fastifyRateLimit, {
    global: false,
    store: redisRateLimitStore({ redis: options.redis, onError: (error) => warn({ err: toLoggableError(error) }) }),
    skipOnError: true,
    errorResponseBuilder: () => new RateLimitedError(),
  });
  // After the plugin has loaded (app.rateLimit exists), before any plugin registered later: so on every route scope.
  app.after((error) => {
    if (error !== null) {
      throw error;
    }
    app.addHook('onRequest', selectLimiter(app, options));
  });
}
