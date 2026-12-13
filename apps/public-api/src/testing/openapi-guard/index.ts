import type { FastifyInstance } from 'fastify';
import { attachOpenApiGuard } from '@orders/core/testing';
import { UNDOCUMENTED_ROUTES, publicApiDocument } from '../../routes/operations/index.ts';

const DOCUMENT = publicApiDocument();

/**
 * Checks every response of `app` (and the request of every 2xx) against the public API document; call before ready().
 * `testRoutes` are routes a test adds itself (`GET /__test/me`), which no document describes.
 */
export function attachDocumentGuard(app: FastifyInstance, testRoutes: readonly string[] = []): void {
  attachOpenApiGuard(app, { document: DOCUMENT, undocumentedRoutes: [...UNDOCUMENTED_ROUTES, ...testRoutes] });
}
