import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cruisedFolders, lintDeps, uncruisedFiles } from './index.ts';

const CLEAN = fileURLToPath(new URL('fixtures/clean/', import.meta.url));
const VIOLATING = fileURLToPath(new URL('fixtures/violating/', import.meta.url));
const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('index.ts', import.meta.url));

function run(root: string): { status: number | null; stdout: string } {
  const result = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout };
}

describe('cruisedFolders', () => {
  it('names the fixed core and contracts folders and every app src that exists', () => {
    // Act + Assert
    expect(cruisedFolders(CLEAN)).toEqual(['packages/core/src', 'apps/demo/src']);
  });
});

describe('uncruisedFiles', () => {
  it('lists, sorted, the files on disk the cruise did not read', () => {
    // Act + Assert
    expect(uncruisedFiles(['b.ts', 'a.ts', 'c.ts'], ['c.ts'])).toEqual(['a.ts', 'b.ts']);
  });

  it('lists nothing when every file was read', () => {
    // Act + Assert
    expect(uncruisedFiles(['a.ts'], ['a.ts', 'node_modules/zod/index.js'])).toEqual([]);
  });
});

describe('lintDeps', () => {
  it('passes a tree that follows the rules and reads every TypeScript file in it', async () => {
    // Act
    const report = await lintDeps(CLEAN);

    // Assert
    expect({ violations: report.violations, missed: report.missed }).toEqual({ violations: 0, missed: [] });
  });

  it('reports platform importing a module by rule name and path', async () => {
    // Act
    const report = await lintDeps(VIOLATING);

    // Assert
    expect(report.violations).toBe(1);
    expect(report.text).toContain(
      'error platform-never-imports-modules: packages/core/src/platform/db/index.ts → packages/core/src/modules/orders/index.ts',
    );
    expect(report.missed).toEqual([]);
  });

  it('reads every TypeScript file of the repository and finds no violation (what `pnpm lint:deps` checks)', async () => {
    // Act
    const report = await lintDeps(REPOSITORY);

    // Assert
    expect({ violations: report.violations, missed: report.missed }).toEqual({ violations: 0, missed: [] });
  });
});

describe('lint-deps script', () => {
  it('exits 0 on a clean tree', () => {
    // Act + Assert
    expect(run(CLEAN).status).toBe(0);
  });

  it('exits 1 and prints the violation on a tree that breaks a rule', () => {
    // Act
    const result = run(VIOLATING);

    // Assert
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('platform-never-imports-modules');
  });
});
