import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as httpEntry from './http.ts';

const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url));

describe('@orders/core/http entry', () => {
  it('is exposed through package.json exports', () => {
    const manifest: unknown = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'));

    expect(manifest).toMatchObject({ exports: { './http': './src/http.ts' } });
  });

  it('exports exactly the HTTP runtime API the apps use', () => {
    expect(Object.keys(httpEntry).sort()).toEqual([
      'CANONICAL_POSITIVE_INTEGER',
      'CREATED',
      'ConfigError',
      'DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS',
      'HTTP_SHUTDOWN_TIMEOUT_MS',
      'NO_CONTENT',
      'OK',
      'StrictIdParam',
      'StrictPageQuery',
      'UnauthorizedError',
      'baseEnvShape',
      'boundedIntegerSchema',
      'buildOpenApiDocument',
      'buildShutdownDeps',
      'createHttpApp',
      'createShutdownHandler',
      'handleShutdownSignals',
      'listenOrExit',
      'loadConfigOrExit',
      'minBytesSecretSchema',
      'parseEnv',
      'parseRequest',
      'problemResponses',
      'processEnvShape',
      'toOrderDto',
      'toPageDto',
      'toProductDto',
      'toStatusHistoryEntryDto',
    ]);
  });
});
