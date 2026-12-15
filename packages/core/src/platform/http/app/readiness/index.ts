import type { FastifyPluginAsync } from 'fastify';
import type { ReadinessResponse } from '@orders/contracts';
import { singleFlight } from '../../../../shared/single-flight/index.ts';
import { OK, SERVICE_UNAVAILABLE } from '../../request/status/index.ts';
import type { ReadinessChecks } from '../../types.ts';

/** Readiness: answers 200 while the database is reachable. */
export const READY_PATH = '/ready';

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
 * GET /ready: requests that arrive while a check is in flight share that check (it may have started shortly before
 * they arrived): a flood of unauthenticated probes against a slow database would otherwise take one pool connection
 * per request. A request never gets the result of a check that settled before it arrived: nothing is cached past
 * settling, so the next request starts a fresh check and an orchestrator sees a change at once.
 */
export function readinessRoutes(checks: ReadinessChecks): FastifyPluginAsync {
  const checkShared = singleFlight(() => checkReadiness(checks));
  return async (app) => {
    app.get(READY_PATH, async (_request, reply) => {
      const body = await checkShared();
      return reply.code(body.status === 'ready' ? OK : SERVICE_UNAVAILABLE).send(body);
    });
  };
}
