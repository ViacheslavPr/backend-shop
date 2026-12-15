import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as full from './http.ts';
import * as processEntry from './process.ts';
import { runNode } from './testing/db/schema-helpers/index.ts';
import type { EntryLoadResult } from './testing/types.ts';

const SRC_DIR = fileURLToPath(new URL('./', import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url));
const NON_TYPE_FASTIFY_IMPORT = /^import (?!type\b).*from 'fastify'/m;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    return entry.isDirectory() ? sourceFiles(`${path}/`) : [path];
  });
}

describe('@orders/core/process entry', () => {
  it('is exposed through package.json exports', () => {
    const manifest: unknown = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'));

    expect(manifest).toMatchObject({ exports: { './process': './src/process.ts' } });
  });

  it('exports exactly the Fastify-free runtime API', () => {
    expect(Object.keys(processEntry).toSorted()).toEqual([
      'ConfigError',
      'DEFAULT_SLOW_QUERY_MS',
      'DEFAULT_SLOW_REDIS_MS',
      'EXIT_FAILURE',
      'EXIT_SUCCESS',
      'HTTP_SHUTDOWN_TIMEOUT_MS',
      'boundedIntegerSchema',
      'buildShutdownDeps',
      'createShutdownHandler',
      'handleShutdownSignals',
      'loadConfigOrExit',
      'parseEnv',
      'processEnvShape',
    ]);
  });

  it('re-exports the same values as the main entry', () => {
    expect(processEntry.parseEnv).toBe(full.parseEnv);
    expect(processEntry.ConfigError).toBe(full.ConfigError);
    expect(processEntry.processEnvShape).toBe(full.processEnvShape);
    expect(processEntry.createShutdownHandler).toBe(full.createShutdownHandler);
  });

  it.each(['platform/process/env/', 'platform/process/lifecycle/', 'platform/process/types.ts', 'process.ts'])(
    'has no runtime fastify import in %s',
    (part) => {
      const files = sourceFiles(SRC_DIR).filter((file) => file.startsWith(`${SRC_DIR}${part}`));

      expect(files.length).toBeGreaterThan(0);
      const offenders = files.filter((file) => NON_TYPE_FASTIFY_IMPORT.test(readFileSync(file, 'utf8')));
      expect(offenders).toEqual([]);
    },
  );
});

// A static scan cannot see a Fastify import reached through another folder, so a child process loads each entry
// with a resolve hook that fails on any `fastify` import. The worker loads `@orders/core` and `/process` at runtime.
describe('@orders/core entries without Fastify (runtime seam)', () => {
  function loadUnderFastifyBan(specifier: string): EntryLoadResult {
    const script = `
      import { registerHooks } from 'node:module';
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'fastify' || specifier.startsWith('fastify/')) {
            throw new Error('fastify imported by ' + context.parentURL);
          }
          return nextResolve(specifier, context);
        },
      });
      try {
        await import(${JSON.stringify(specifier)});
        console.log(JSON.stringify({ loaded: true }));
      } catch (error) {
        console.error(error.message);
        console.log(JSON.stringify({ loaded: false, reason: String(error.message).split(' by ')[0] }));
      }`;
    const run = runNode(['--input-type=module', '--eval', script]);
    expect(run.status, run.output).toBe(0);
    return { reported: JSON.parse(run.output.trim().split('\n')[0] ?? ''), output: run.output };
  }

  it.each(['@orders/core', '@orders/core/process'])('%s loads with every fastify import banned', (specifier) => {
    // On failure the child's stderr (in `output`) names the file that imported fastify.
    const { reported, output } = loadUnderFastifyBan(specifier);
    expect(reported, output).toEqual({ loaded: true });
  });

  it('control: @orders/core/http trips the ban, so the hook really sees fastify imports', () => {
    expect(loadUnderFastifyBan('@orders/core/http').reported).toEqual({ loaded: false, reason: 'fastify imported' });
  });
});
