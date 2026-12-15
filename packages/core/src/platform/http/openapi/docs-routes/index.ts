import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import type { FastifyPluginAsync } from 'fastify';
import type { DocsRoutesOptions } from '../../types.ts';
import { JSON_CONTENT_TYPE } from '../build-document/index.ts';

/** Where every API serves its OpenAPI document. */
export const OPENAPI_JSON_PATH = '/openapi.json';
/** Where an API with a UI serves Swagger UI. */
export const DOCS_UI_PATH = '/docs';

// Swagger UI loads only its own files: no inline script, no third-party origin, no validator call-out.
export const DOCS_UI_CSP =
  "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'";

function getAndHead(url: string): readonly string[] {
  return [`GET ${url}`, `HEAD ${url}`];
}

// The routes @fastify/swagger-ui 6 registers under its prefix, as onRoute reports them; docs-routes/index.test.ts pins
// them against a real app. Fastify also serves GET /docs/ for the prefixed '/' route but runs no onRoute hook for it,
// so only the HEAD it generates beside it is reported; the test loads the page under /docs/ too.
const UI_ROUTES: readonly string[] = [
  ...['', '/json', '/yaml', '/static/index.html', '/static/swagger-initializer.js', '/static/*'].flatMap((suffix) =>
    getAndHead(`${DOCS_UI_PATH}${suffix}`),
  ),
  `HEAD ${DOCS_UI_PATH}/`,
];

/** The routes docsRoutes registers, as `METHOD /url`: what the route-coverage tests leave out of the document. */
export function docsRouteKeys({ ui }: Pick<DocsRoutesOptions, 'ui'>): readonly string[] {
  return [...getAndHead(OPENAPI_JSON_PATH), ...(ui ? UI_ROUTES : [])];
}

/**
 * GET /openapi.json with the given document and, with `ui`, Swagger UI on /docs reading the same document. Register
 * it inside a scope whose onRequest hook should guard it (private API: x-api-key). Reads only its own package files
 * at runtime, so a read-only filesystem is fine.
 */
export function docsRoutes(options: DocsRoutesOptions): FastifyPluginAsync {
  return async (scope) => {
    scope.get(OPENAPI_JSON_PATH, async (_request, reply) => reply.type(JSON_CONTENT_TYPE).send(options.document));
    if (!options.ui) {
      return;
    }
    // @fastify/swagger types its document as mutable OpenAPI 3.0, so it gets a stub and the UI's /docs/json answers
    // with our document through transformSpecification; nothing else reads the stub.
    const { title, version } = options.document.info;
    await scope.register(fastifySwagger, {
      mode: 'static',
      specification: { document: { openapi: options.document.openapi, info: { title, version }, paths: {} } },
    });
    await scope.register(fastifySwaggerUi, {
      routePrefix: DOCS_UI_PATH,
      staticCSP: DOCS_UI_CSP,
      transformSpecificationClone: false,
      transformSpecification: () => options.document,
    });
  };
}
