import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as full from './http.ts';
import * as processEntry from './process.ts';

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
    expect(Object.keys(processEntry).sort()).toEqual([
      'ConfigError',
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

  it.each(['platform/process/env/', 'platform/process/lifecycle/', 'process.ts'])('has no runtime fastify import in %s', (part) => {
    const files = sourceFiles(SRC_DIR).filter((file) => file.startsWith(`${SRC_DIR}${part}`));

    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((file) => NON_TYPE_FASTIFY_IMPORT.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
