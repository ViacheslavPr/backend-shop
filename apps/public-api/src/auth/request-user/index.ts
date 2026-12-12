import type { FastifyRequest } from 'fastify';

// Keyed by the request object: the entry goes away with the request, and no cast is needed to read it back.
const userIds = new WeakMap<FastifyRequest, number>();

/** Records the user the auth hook let through, for the route handler of the same request. */
export function rememberUser(request: FastifyRequest, userId: number): void {
  userIds.set(request, userId);
}

/** The user the auth hook let through; a route outside the guarded scope calling this is a bug (500). */
export function authenticatedUser(request: FastifyRequest): number {
  const userId = userIds.get(request);
  if (userId === undefined) {
    throw new Error('authenticatedUser called on a request the auth hook did not pass');
  }
  return userId;
}
