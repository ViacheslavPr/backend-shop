import type { FastifyPluginAsync } from 'fastify';

/** Static liveness: answers while the process runs, whatever its dependencies. */
export const HEALTH_PATH = '/health';

/** GET /health and the HEAD Fastify adds beside it, as `METHOD /url`: infrastructure, left out of every API document. */
export const LIVENESS_ROUTES: readonly string[] = [`GET ${HEALTH_PATH}`, `HEAD ${HEALTH_PATH}`];

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get(HEALTH_PATH, async () => ({ status: 'ok' }));
};
