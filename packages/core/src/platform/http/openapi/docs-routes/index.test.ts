import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildOpenApiDocument } from '../build-document/index.ts';
import { JSON_CONTENT_TYPE } from '../build-document/index.ts';
import { buildTestApp } from '../../../../testing/http/test-app/index.ts';
import { routeCollector, routeKey } from '../../../../testing/http/routes/index.ts';
import type { OpenApiDocument } from '../../types.ts';
import { DOCS_UI_PATH, OPENAPI_JSON_PATH, docsRouteKeys, docsRoutes } from './index.ts';

const DOCUMENT: OpenApiDocument = buildOpenApiDocument({ title: 'Docs test', version: '1.2.3' }, [
  { method: 'GET', path: '/things', operationId: 'listThings', tags: [], summary: 'List', responses: { 200: { description: 'Things', schema: z.array(z.string()).meta({ id: 'Names', description: 'Names' }) } } },
]);
// <script src="..."> and <link href="...">: every asset the Swagger UI page loads.
const ASSET_REFERENCE = /(?:src|href)="([^"]+)"/g;

function appWith(ui: boolean): { readonly testApp: ReturnType<typeof buildTestApp>; readonly routes: readonly string[] } {
  const collector = routeCollector();
  const testApp = buildTestApp();
  // Only the routes of docsRoutes: the scope's own hook does not see /health and /ready of the root.
  void testApp.app.register(async (scope) => {
    scope.addHook('onRoute', collector.onRoute);
    await scope.register(docsRoutes({ document: DOCUMENT, ui }));
  });
  return {
    testApp,
    get routes() {
      return collector.routes.map(routeKey);
    },
  };
}

describe('docsRoutes without the UI (private API)', () => {
  const registered = appWith(false);
  const { testApp } = registered;

  beforeAll(async () => {
    await testApp.app.ready();
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('serves the document as JSON on /openapi.json', async () => {
    const response = await testApp.app.inject({ method: 'GET', url: OPENAPI_JSON_PATH });

    expect([response.statusCode, response.headers['content-type'], response.json()]).toEqual([200, `${JSON_CONTENT_TYPE}; charset=utf-8`, DOCUMENT]);
  });

  it('registers only the JSON route, as docsRouteKeys(false) names it', () => {
    expect([registered.routes, docsRouteKeys(false)]).toEqual([
      ['GET /openapi.json', 'HEAD /openapi.json'],
      ['GET /openapi.json', 'HEAD /openapi.json'],
    ]);
  });

  it('serves no UI', async () => {
    const response = await testApp.app.inject({ method: 'GET', url: DOCS_UI_PATH });

    expect(response.statusCode).toBe(404);
  });
});

describe('docsRoutes with the UI (public API)', () => {
  const registered = appWith(true);
  const { testApp } = registered;

  beforeAll(async () => {
    await testApp.app.ready();
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('serves Swagger UI as HTML on /docs, under a self-only content security policy', async () => {
    const response = await testApp.app.inject({ method: 'GET', url: DOCS_UI_PATH });

    expect([response.statusCode, response.headers['content-type'], response.body]).toEqual([200, 'text/html; charset=utf-8', expect.stringContaining('<div id="swagger-ui"></div>')]);
    expect(response.headers['content-security-policy']).toEqual(expect.stringContaining("script-src 'self'"));
  });

  it('serves every script and stylesheet the page loads', async () => {
    const page = await testApp.app.inject({ method: 'GET', url: DOCS_UI_PATH });
    const assets = [...page.body.matchAll(ASSET_REFERENCE)].map((match) => match[1] ?? '');
    const answers = await Promise.all(assets.map(async (url) => [url, (await testApp.app.inject({ method: 'GET', url })).statusCode]));

    expect(assets.length).toBeGreaterThan(3);
    expect(answers).toEqual(assets.map((url) => [url, 200]));
  });

  it('points the UI at the same document it serves on /openapi.json', async () => {
    const uiDocument = await testApp.app.inject({ method: 'GET', url: `${DOCS_UI_PATH}/json` });
    const json = await testApp.app.inject({ method: 'GET', url: OPENAPI_JSON_PATH });

    expect([uiDocument.statusCode, uiDocument.json(), json.json()]).toEqual([200, DOCUMENT, DOCUMENT]);
  });

  it('registers exactly the routes docsRouteKeys(true) names', () => {
    expect([...registered.routes].sort()).toEqual([...docsRouteKeys(true)].sort());
  });
});
