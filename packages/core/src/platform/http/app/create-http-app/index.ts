import fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { handleError, handleNotFound } from '../../errors/error-handler/index.ts';
import { REQUEST_ID_HEADER, resolveRequestId } from '../request-id/index.ts';
import { healthRoutes } from '../health/index.ts';
import { readinessRoutes } from '../readiness/index.ts';
import type { HttpAppOptions } from '../../types.ts';

// Same message as Fastify's own completion log, so both kinds of request read alike.
const REQUEST_COMPLETED_MESSAGE = 'request completed';
const TEXT_PLAIN = 'text/plain';

function echoRequestId(request: FastifyRequest, reply: FastifyReply): void {
  reply.header(REQUEST_ID_HEADER, request.id);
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

/**
 * A JSON-only Fastify app with request ids, problem+json errors, GET /health (static liveness) and GET /ready
 * (the given dependency checks); services add their routes.
 */
export function createHttpApp(options: HttpAppOptions): FastifyInstance {
  const app = fastify({
    loggerInstance: options.logger,
    genReqId: resolveRequestId,
    frameworkErrors: handleFrameworkError,
  });
  // First of all, so it sees every route, the ones a caller adds directly on the root included.
  if (options.onRoute !== undefined) {
    app.addHook('onRoute', options.onRoute);
  }

  // onRequest runs before any handler, so error responses carry the id too.
  app.addHook('onRequest', async (request, reply) => {
    echoRequestId(request, reply);
  });
  app.setErrorHandler(handleError);
  app.setNotFoundHandler(handleNotFound);
  // JSON-only API: without Fastify's default text/plain parser such bodies get 415 instead of reaching parseRequest.
  app.removeContentTypeParser(TEXT_PLAIN);

  void app.register(healthRoutes);
  void app.register(readinessRoutes(options.readiness));

  return app;
}
