import { z } from 'zod';

const DependencyState = z.enum(['up', 'down']);

const ReadinessBody = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.object({
    database: DependencyState,
    cache: DependencyState,
  }),
});

// PostgreSQL is required and Redis only reported, so readiness follows the database alone.
function isStatusOfDatabase({ status, checks }: z.infer<typeof ReadinessBody>): boolean {
  return (status === 'ready') === (checks.database === 'up');
}

/** Body of GET /ready: 200 when `status` is 'ready', 503 when 'not_ready'. */
export const ReadinessResponse = ReadinessBody.refine(isStatusOfDatabase, {
  message: "status must be 'ready' exactly when the database is up",
  path: ['status'],
  // A failed field check already explains the rejection; one issue per cause.
  when: (payload) => payload.issues.length === 0,
}).meta({
  id: 'ReadinessResponse',
  description: "Readiness of this instance: 'ready' (200) exactly when the database is up; the cache is only reported.",
  examples: [
    { status: 'ready', checks: { database: 'up', cache: 'up' } },
    { status: 'not_ready', checks: { database: 'down', cache: 'up' } },
  ],
});
export type ReadinessResponse = z.infer<typeof ReadinessResponse>;
