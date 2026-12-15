import fastify, { LogController } from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest, HookHandlerDoneFunction } from 'fastify';
import { REQUEST_ID_LOG_KEY, runWithLogContext } from '../../../logger/log-context/index.ts';
import { handleError, handleNotFound } from '../../errors/error-handler/index.ts';
import { REQUEST_ID_HEADER, resolveRequestId } from '../request-id/index.ts';
import { healthRoutes } from '../health/index.ts';
import { readinessRoutes } from '../readiness/index.ts';
import { registerRateLimit } from '../rate-limit/index.ts';
import type { HttpAppOptions } from '../../types.ts';

/**
 * How long a client may take to send a whole request (headers and body). Fastify 5 sets none (0) and so turns off
 * Node's own 300 s default: a client that stalls mid-body would hold its connection forever. Node answers 408 and
 * closes the connection. Above DATABASE_TRANSACTION_TIMEOUT_MS (and so the statement timeout) and
 * HTTP_SHUTDOWN_TIMEOUT_MS; the relation is checked in tests/timeouts.test.ts, as importing the database constants here
 * would load Prisma into @orders/core/http. It does not touch an idle keep-alive connection (keepAliveTimeout does).
 */
export const HTTP_REQUEST_TIMEOUT_MS = 30_000;

/**
 * How many times per request timeout Node checks for expired requests (connectionsCheckingInterval, 30 s by default),
 * so a request is cut off at most a tenth of the timeout late, not up to 30 s late.
 */
export const REQUEST_TIMEOUT_CHECKS = 10;

// Same message as Fastify's own completion log, so both kinds of request read alike.
const REQUEST_COMPLETED_MESSAGE = 'request completed';
const TEXT_PLAIN = 'text/plain';

function echoRequestId(request: FastifyRequest, reply: FastifyReply): void {
  reply.header(REQUEST_ID_HEADER, request.id);
}

// The rest of the request (later hooks, handler, services, the reply) runs inside the context, so every line written
// meanwhile carries the id, root-logger lines included (cache, Redis client). Callback style: `done` must be called
// inside run(); an async hook would return before the chain continues and the chain would leave the context.
// Framework errors (handleFrameworkError) never reach onRequest: their lines carry the id only through request.log and
// reply.log, which Fastify binds to it.
function enterRequestLogContext(request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction): void {
  echoRequestId(request, reply);
  runWithLogContext({ [REQUEST_ID_LOG_KEY]: request.id }, done);
}

// Fastify attaches its completion log only to routed requests, so framework errors log it here.
function logCompletion(reply: FastifyReply): void {
  const startedAt = performance.now();
  reply.raw.once('finish', () => {
    reply.log.info({ res: reply, responseTime: performance.now() - startedAt }, REQUEST_COMPLETED_MESSAGE);
  });
}

// Framework errors (e.g. an undecodable URL) skip the onRequest hook, so the id is echoed here.
function handleFrameworkError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  logCompletion(reply);
  echoRequestId(request, reply);
  handleError(error, request, reply);
}

/** The request timeout, refused unless a positive integer: 0 turns Node's timeout off, the rest is meaningless. */
function requestTimeoutOf(options: HttpAppOptions): number {
  const requestTimeoutMs = options.requestTimeoutMs ?? HTTP_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw new Error(`requestTimeoutMs must be a positive integer, got ${String(requestTimeoutMs)}`);
  }
  return requestTimeoutMs;
}

function trustedProxiesOf(options: HttpAppOptions): false | string[] {
  const proxies = options.trustProxy ?? [];
  return proxies.length === 0 ? false : [...proxies];
}

/**
 * A JSON-only Fastify app with request ids, problem+json errors, GET /health (static liveness) and GET /ready
 * (the given dependency checks), and with `rateLimit` per-client-IP limits on every route the caller adds; services
 * add their routes. Throws on a `requestTimeoutMs` that is not a positive integer and on invalid rate limits.
 */
export function createHttpApp(options: HttpAppOptions): FastifyInstance {
  const requestTimeoutMs = requestTimeoutOf(options);
  const connectionsCheckingInterval = Math.max(1, Math.floor(requestTimeoutMs / REQUEST_TIMEOUT_CHECKS));
  const app = fastify({
    loggerInstance: options.logger,
    genReqId: resolveRequestId,
    // Fastify's request logger binds the id as requestId (not its default reqId): the field the log context adds to
    // every other line, so one name follows a request through Fastify's lines, the services' and the worker's.
    logController: new LogController({ requestIdLogLabel: REQUEST_ID_LOG_KEY }),
    frameworkErrors: handleFrameworkError,
    requestTimeout: requestTimeoutMs,
    // Only the listed proxies: request.ip (the rate-limit key) must never come from an entry the client wrote.
    trustProxy: trustedProxiesOf(options),
    // Also given to the constructor: on Node 26 the property Fastify sets after it is never checked (verified: the
    // stalled-body test hangs with the property alone). Equal values, so Fastify's assignment changes nothing.
    http: { requestTimeout: requestTimeoutMs, connectionsCheckingInterval },
  });
  // First of all, so it sees every route, the ones a caller adds directly on the root included.
  if (options.onRoute !== undefined) {
    app.addHook('onRoute', options.onRoute);
  }

  // onRequest runs before any handler, so error responses carry the id too. Added before every other hook (scoped
  // plugins' auth hooks run after the root's), so they log inside the request's context.
  app.addHook('onRequest', enterRequestLogContext);
  app.setErrorHandler(handleError);
  app.setNotFoundHandler(handleNotFound);
  // JSON-only API: without Fastify's default text/plain parser such bodies get 415 instead of reaching parseRequest.
  app.removeContentTypeParser(TEXT_PLAIN);
  // Before the routes: its hook must be on the root before any route scope is created.
  if (options.rateLimit !== undefined) {
    registerRateLimit(app, options.rateLimit);
  }

  void app.register(healthRoutes);
  void app.register(readinessRoutes(options.readiness));

  return app;
}
