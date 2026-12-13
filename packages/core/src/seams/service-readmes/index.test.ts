import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

// Every microservice has a README (user's rule), and the README documents every env variable its config schema
// declares. The names come from the exported `EnvSchema` of `apps/<app>/src/config/index.ts`, never from a hand
// list, so adding a variable to a schema without documenting it fails here.

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const APPS_DIR = join(REPO_ROOT, 'apps');
const README = 'README.md';
const CONFIG_ENTRY = 'src/config/index.ts';

/** What an app's config module must export: a Zod object schema of its environment. */
const ConfigModule = z.object({ EnvSchema: z.object({ shape: z.record(z.string(), z.unknown()) }) });

function listApps(): string[] {
  return readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
}

async function readEnvNames(app: string): Promise<string[]> {
  const config: unknown = await import(pathToFileURL(join(APPS_DIR, app, CONFIG_ENTRY)).href);
  return Object.keys(ConfigModule.parse(config).EnvSchema.shape).toSorted();
}

/** Names the README does not mention as a code span (`NAME`). */
function undocumentedNames(readme: string, names: readonly string[]): string[] {
  return names.filter((name) => !readme.includes(`\`${name}\``));
}

describe('service READMEs: undocumentedNames', () => {
  it('reports a name the README does not mention as code', () => {
    expect(undocumentedNames('| `PORT` | no |\nREDIS_URL in prose only', ['PORT', 'REDIS_URL'])).toEqual(['REDIS_URL']);
  });

  it('does not count a longer name that only contains the name', () => {
    expect(undocumentedNames('`DATABASE_URL_RO`', ['DATABASE_URL'])).toEqual(['DATABASE_URL']);
  });

  it('accepts a README that mentions every name', () => {
    expect(undocumentedNames('`PORT` and `HOST`', ['PORT', 'HOST'])).toEqual([]);
  });
});

describe('service READMEs: every app', () => {
  it('finds the three deployables in apps/', () => {
    expect(listApps()).toEqual(['private-api', 'public-api', 'worker']);
  });

  it('has a README.md in every directory of apps/', () => {
    expect(listApps().filter((app) => !existsSync(join(APPS_DIR, app, README)))).toEqual([]);
  });

  it.each(listApps())('%s: the config schema declares variables and the README documents each one', async (app) => {
    const names = await readEnvNames(app);
    const readme = readFileSync(join(APPS_DIR, app, README), 'utf8');

    expect(names).toContain('DATABASE_URL');
    expect(undocumentedNames(readme, names)).toEqual([]);
  });
});
