import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as httpEntry from './http.ts';
import { runNode } from './testing/db/schema-helpers/index.ts';
import type { EntryLoadResult } from './testing/types.ts';

const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url));

describe('@orders/core/http entry', () => {
  it('is exposed through package.json exports', () => {
    const manifest: unknown = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'));

    expect(manifest).toMatchObject({ exports: { './http': './src/http.ts' } });
  });

  it('exports exactly the HTTP runtime API the apps use', () => {
    expect(Object.keys(httpEntry).toSorted()).toEqual([
      'CANONICAL_POSITIVE_INTEGER',
      'CREATED',
      'ConfigError',
      'DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS',
      'DB_FAILURE_STATEMENT_TIMEOUT',
      'DEFAULT_SLOW_QUERY_MS',
      'DEFAULT_SLOW_REDIS_MS',
      'DOCS_UI_PATH',
      'HEALTH_PATH',
      'HTTP_SHUTDOWN_TIMEOUT_MS',
      'JSON_BODY_PROBLEMS',
      'LIVENESS_ROUTES',
      'NO_CONTENT',
      'OK',
      'OPENAPI_JSON_PATH',
      'PATH_PARAMETER_PROBLEMS',
      'PROBLEM_CODE',
      'RATE_LIMIT_WINDOW_MS',
      'REQUEST_ID_RESPONSE_HEADER',
      'RETRY_AFTER_RESPONSE_HEADER',
      'StrictIdParam',
      'StrictPageQuery',
      'UnauthorizedError',
      'baseEnvShape',
      'boundedIntegerSchema',
      'buildOpenApiDocument',
      'buildShutdownDeps',
      'combineProblemCodes',
      'createHttpApp',
      'createShutdownHandler',
      'docsRouteKeys',
      'docsRoutes',
      'handleShutdownSignals',
      'listenOrExit',
      'loadConfigOrExit',
      'minBytesSecretSchema',
      'packageVersion',
      'parseEnv',
      'parseRequest',
      'problemResponses',
      'processEnvShape',
      'rateLimitMaxSchema',
      'serverProblemResponses',
      'toOrderDto',
      'toPageDto',
      'toProductDto',
      'toStatusHistoryEntryDto',
      'withRateLimit',
      'withRequestId',
      'writeOpenApiDocument',
    ]);
  });
});

// The apps load @orders/core/http for the error handler and the request helpers; it must not load the Prisma runtime
// (the generated client and @prisma/*). As in the Fastify ban of process.test.ts, a child process loads the entry with
// a resolve hook that fails on any import resolving into the generated client or naming a @prisma package, so the
// whole import graph of src/http.ts is checked, however indirect the path.
describe('@orders/core/http without Prisma (runtime seam)', () => {
  function loadUnderPrismaBan(specifier: string): EntryLoadResult {
    const script = `
      import { registerHooks } from 'node:module';
      registerHooks({
        resolve(specifier, context, nextResolve) {
          const resolved = nextResolve(specifier, context);
          if (specifier.startsWith('@prisma/') || resolved.url.includes('/generated/prisma/')) {
            throw new Error('prisma imported: ' + resolved.url + ' by ' + context.parentURL);
          }
          return resolved;
        },
      });
      try {
        await import(${JSON.stringify(specifier)});
        console.log(JSON.stringify({ loaded: true }));
      } catch (error) {
        console.error(error.message);
        console.log(JSON.stringify({ loaded: false, reason: String(error.message).split(':')[0] }));
      }`;
    const run = runNode(['--input-type=module', '--eval', script]);
    expect(run.status, run.output).toBe(0);
    return { reported: JSON.parse(run.output.trim().split('\n')[0] ?? ''), output: run.output };
  }

  it('loads with every Prisma import banned', () => {
    // Act: on failure the child's stderr (in `output`) names the module and its importer.
    const { reported, output } = loadUnderPrismaBan('@orders/core/http');

    // Assert
    expect(reported, output).toEqual({ loaded: true });
  });

  it('control: @orders/core trips the ban, so the hook really sees Prisma imports', () => {
    // Act + Assert
    expect(loadUnderPrismaBan('@orders/core').reported).toEqual({ loaded: false, reason: 'prisma imported' });
  });
});
