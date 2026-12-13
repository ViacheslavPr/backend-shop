import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Every microservice has a README (user's rule). Whether each README documents exactly its app's env schema is
// checked inside the app (`apps/<app>/src/seams/readme`), next to the schema it imports.

const APPS_DIR = fileURLToPath(new URL('../../../../../apps/', import.meta.url));
const README = 'README.md';

function listApps(): string[] {
  return readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
}

describe('service READMEs', () => {
  it('finds the three deployables in apps/', () => {
    expect(listApps()).toEqual(['private-api', 'public-api', 'worker']);
  });

  it('has a README.md in every directory of apps/', () => {
    expect(listApps().filter((app) => !existsSync(join(APPS_DIR, app, README)))).toEqual([]);
  });
});
