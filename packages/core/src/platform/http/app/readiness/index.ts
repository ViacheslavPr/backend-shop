import type { FastifyPluginAsync } from 'fastify';
import type { ReadinessResponse } from '@orders/contracts';
import { singleFlight } from '../../../../shared/single-flight/index.ts';
import { OK, SERVICE_UNAVAILABLE } from '../../request/status/index.ts';
import type { ReadinessChecks } from '../../types.ts';

function stateOf(isUp: boolean): ReadinessResponse['checks']['database'] {
  return isUp ? 'up' : 'down';
}

// PostgreSQL is required and Redis only reported: the app serves the catalog from the database when the cache is down.
async function checkReadiness(checks: ReadinessChecks): Promise<ReadinessResponse> {
  const [isDatabaseUp, isCacheUp] = await Promise.all([checks.database(), checks.cache()]);
  return {
    status: isDatabaseUp ? 'ready' : 'not_ready',
    checks: { database: stateOf(isDatabaseUp), cache: stateOf(isCacheUp) },
  };
}

/**
 * GET /ready: asks every dependency on each request, so an orchestrator sees a change at once. Requests that arrive
 * while a check is in flight share it: a ping's timeout bounds only its answer, not its work, so a flood of
 * unauthenticated probes against a slow database would otherwise hold every pool connection. Nothing is cached.
 */
export function readinessRoutes(checks: ReadinessChecks): FastifyPluginAsync {
  const checkShared = singleFlight(async () => checkReadiness(checks));
  return async (app) => {
    app.get('/ready', async (_request, reply) => {
      const body = await checkShared();
      return reply.code(body.status === 'ready' ? OK : SERVICE_UNAVAILABLE).send(body);
    });
  };
}
