import type { FastifyInstance } from 'fastify';
import { attachOpenApiGuard } from '@orders/core/testing';
import { UNDOCUMENTED_ROUTES, privateApiDocument } from '../../routes/operations/index.ts';

const DOCUMENT = privateApiDocument();

/**
 * Checks every response of `app` (and the request of every 2xx) against the private API document; call before ready().
 * `testRoutes` are routes a test adds itself (`GET /guarded`), which no document describes.
 */
export function attachDocumentGuard(app: FastifyInstance, testRoutes: readonly string[] = []): void {
  attachOpenApiGuard(app, { document: DOCUMENT, undocumentedRoutes: [...UNDOCUMENTED_ROUTES, ...testRoutes] });
}
