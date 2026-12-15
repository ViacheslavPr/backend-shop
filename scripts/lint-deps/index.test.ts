import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cruisedFolders, lintDeps, uncruisedFiles } from './index.ts';
import type { ScriptRun } from '../types.ts';

const CLEAN = fileURLToPath(new URL('fixtures/clean/', import.meta.url));
const RULES = fileURLToPath(new URL('fixtures/rules/', import.meta.url));
const VIOLATING = `${RULES}platform-never-imports-modules/`;
const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('index.ts', import.meta.url));
/** The rules file itself, so a rule added without a fixture fails the completeness test below. */
const CONFIG: { forbidden: readonly { name: string }[] } = createRequire(import.meta.url)(
  '../../.dependency-cruiser.cjs',
);

const CORE = 'packages/core/src';
/** The fake npm packages of fixtures/node_modules, as seen from a rule tree (two folders below it). */
const NPM = '../../node_modules';

/**
 * One fixture tree per rule, under fixtures/rules/<rule>/: the imports that break the rule and, in the same tree, the
 * allowed counterparts. Each row is every violation the tree yields, so an allowed import that were flagged fails too.
 */
const RULE_CASES: readonly (readonly [rule: string, found: readonly string[]])[] = [
  // a value cycle a <-> b; a cycle of type-only imports (c <-> d) is allowed
  ['no-circular', [`${CORE}/shared/a/index.ts → ${CORE}/shared/b/index.ts`]],
  // allowed: modules -> platform
  ['platform-never-imports-modules', [`${CORE}/platform/db/index.ts → ${CORE}/modules/orders/index.ts`]],
  // a type-only import of the generated client counts too; allowed: shared -> shared
  [
    'shared-imports-nothing-above-it',
    [
      `${CORE}/shared/ids/index.ts → packages/core/generated/prisma/client.ts`,
      `${CORE}/shared/money/index.ts → ${CORE}/platform/db/index.ts`,
    ],
  ],
  // allowed: another module's index.ts, and the module's own internals
  [
    'other-module-only-through-its-index',
    [`${CORE}/modules/orders/services/bad/index.ts → ${CORE}/modules/catalog/entities/product/index.ts`],
  ],
  // an allow-list: a module it was never meant to import (billing) is refused like a named one; allowed: catalog, outbox
  [
    'orders-imports-only-catalog-and-outbox',
    [
      `${CORE}/modules/orders/index.ts → ${CORE}/modules/auth/index.ts`,
      `${CORE}/modules/orders/index.ts → ${CORE}/modules/billing/index.ts`,
    ],
  ],
  // an allow-list, as above; allowed: catalog -> outbox
  [
    'catalog-imports-only-outbox',
    [
      `${CORE}/modules/catalog/index.ts → ${CORE}/modules/billing/index.ts`,
      `${CORE}/modules/catalog/index.ts → ${CORE}/modules/orders/index.ts`,
    ],
  ],
  // allowed: auth's own internals
  [
    'auth-and-outbox-import-no-module',
    [
      `${CORE}/modules/auth/index.ts → ${CORE}/modules/catalog/index.ts`,
      `${CORE}/modules/outbox/index.ts → ${CORE}/modules/orders/index.ts`,
    ],
  ],
  // a module not in the allow-list (billing); allowed: its own internals
  ['new-module-imports-no-module', [`${CORE}/modules/billing/index.ts → ${CORE}/modules/catalog/index.ts`]],
  // every driver, type-only included; allowed: zod, shared, another entity
  [
    'entities-are-pure',
    [
      `${CORE}/modules/catalog/entities/product/index.ts → ${NPM}/@prisma/client/index.js`,
      `${CORE}/modules/catalog/entities/product/index.ts → ${NPM}/fastify/index.js`,
      `${CORE}/modules/catalog/entities/product/index.ts → ${NPM}/ioredis/index.js`,
      `${CORE}/modules/catalog/entities/product/index.ts → ${NPM}/pg/index.js`,
      `${CORE}/modules/catalog/entities/product/index.ts → ${CORE}/platform/db/index.ts`,
    ],
  ],
  // allowed: the module's own entities and contracts
  [
    'mappers-import-only-entities-and-contracts',
    [
      `${CORE}/modules/orders/mappers/order/index.ts → ${NPM}/zod/index.js`,
      `${CORE}/modules/orders/mappers/order/index.ts → ${CORE}/modules/orders/services/order/index.ts`,
      `${CORE}/modules/orders/mappers/order/index.ts → ${CORE}/shared/money/index.ts`,
    ],
  ],
  // allowed: platform/db and the module's entities; platform/logger/log-context only from the outbox repository
  [
    'repositories-import-only-platform-db',
    [
      `${CORE}/modules/orders/repositories/order/index.ts → ${CORE}/platform/cache/index.ts`,
      `${CORE}/modules/orders/repositories/order/index.ts → ${CORE}/platform/http/index.ts`,
      `${CORE}/modules/orders/repositories/order/index.ts → ${CORE}/platform/logger/create-logger/index.ts`,
      `${CORE}/modules/orders/repositories/order/index.ts → ${CORE}/platform/logger/log-context/index.ts`,
    ],
  ],
  // allowed: platform/db and platform/logger/log-context (the request id stored with each event)
  [
    'outbox-repository-imports-only-platform-db-and-log-context',
    [`${CORE}/modules/outbox/repositories/outbox/index.ts → ${CORE}/platform/logger/create-logger/index.ts`],
  ],
  // allowed: repositories -> entities
  [
    'repositories-import-no-services-or-mappers',
    [`${CORE}/modules/orders/repositories/order/index.ts → ${CORE}/modules/orders/services/order/index.ts`],
  ],
  // allowed: a type-only import anywhere, repositories/, platform/db/ and the src/index.ts re-export
  [
    'prisma-only-in-repositories-and-platform-db',
    [
      `${CORE}/modules/orders/services/order/index.ts → ${NPM}/@prisma/client/index.js`,
      `${CORE}/modules/orders/services/order/index.ts → packages/core/generated/prisma/client.ts`,
    ],
  ],
  // allowed: a *.test.ts file, and testing/ itself
  ['only-tests-import-testing', [`${CORE}/platform/db/index.ts → ${CORE}/testing/tracker/index.ts`]],
  // reached through two files and a type-only import; allowed: http.ts -> fastify
  ['core-entries-never-reach-fastify', [`${CORE}/process.ts → ${NPM}/fastify/index.js`]],
  // allowed: an entry of core's package.json "exports"
  ['apps-import-only-core-entries', [`apps/demo/src/main.ts → ${CORE}/platform/db/index.ts`]],
  // tests included, a seams/ test too; allowed: a test importing its own app
  [
    'apps-import-no-other-app',
    [
      'apps/alpha/src/main.ts → apps/beta/src/main.ts',
      'apps/alpha/src/seams/beta/index.test.ts → apps/beta/src/main.ts',
    ],
  ],
  // anchored on the package segment: `zodiac` is not zod, and the tree's own node_modules/ (a path with no leading
  // slash) counts as well as a parent one; allowed: zod, and any npm package from a test
  ['contracts-import-only-zod', ['packages/contracts/src/orders/index.ts → node_modules/zodiac/index.js']],
  // tests included; allowed: contracts' own files
  [
    'contracts-import-no-core',
    [
      `packages/contracts/src/orders/index.test.ts → ${CORE}/index.ts`,
      `packages/contracts/src/orders/index.ts → ${CORE}/index.ts`,
    ],
  ],
  // allowed: a builtin in a test
  ['contracts-use-no-node-builtins', ['packages/contracts/src/orders/index.ts → crypto']],
  // allowed: core -> contracts
  ['core-imports-no-app', [`${CORE}/index.ts → apps/demo/src/main.ts`]],
];

function run(root: string): ScriptRun {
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
    expect({ found: report.found, missed: report.missed }).toEqual({ found: [], missed: [] });
  });

  it.each(RULE_CASES)(
    '%s: reports exactly the violating imports of its tree and passes the allowed ones',
    async (rule, found) => {
      // Act
      const report = await lintDeps(`${RULES}${rule}/`);

      // Assert
      expect(report.found).toEqual(found.map((line) => `${rule}: ${line}`));
      expect(report.violations).toBe(found.length);
      expect(report.missed).toEqual([]);
    },
  );

  it('has a fixture tree for every rule of .dependency-cruiser.cjs', () => {
    // Act + Assert
    expect(RULE_CASES.map(([rule]) => rule).toSorted()).toEqual(CONFIG.forbidden.map(({ name }) => name).toSorted());
  });

  it('puts the violations in the report text by rule name and path', async () => {
    // Act
    const report = await lintDeps(VIOLATING);

    // Assert
    expect(report.text).toContain(
      'error platform-never-imports-modules: packages/core/src/platform/db/index.ts → packages/core/src/modules/orders/index.ts',
    );
  });

  it('reads every TypeScript file of the repository and finds no violation (what `pnpm lint:deps` checks)', async () => {
    // Act
    const report = await lintDeps(REPOSITORY);

    // Assert
    expect({ found: report.found, missed: report.missed }).toEqual({ found: [], missed: [] });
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

/** The repository's own fixture folders (installed packages under node_modules/ carry fixtures of their own). */
const FIXTURE_PATHSPECS = ['scripts', 'packages/*/src', 'packages/*/prisma', 'apps/*/src'].map(
  (root) => `:(glob)${root}/**/fixtures/**`,
);

function gitFiles(args: readonly string[]): readonly string[] {
  const result = spawnSync('git', ['ls-files', ...args, '--', ...FIXTURE_PATHSPECS], {
    cwd: REPOSITORY,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.stderr}`);
  }
  return result.stdout.split('\n').filter(Boolean);
}

describe('fixture trees', () => {
  // A fixture git ignores (a generated/ or node_modules/ folder inside one) passes locally and is missing in CI's
  // checkout: lint-deps' Prisma rules once lost their generated client that way. Every fixture file must be committed.
  it('are committed: no file under a fixtures/ folder of the repository is ignored or untracked', () => {
    // Act + Assert
    expect({
      ignored: gitFiles(['--others', '--ignored', '--exclude-standard']),
      untracked: gitFiles(['--others', '--exclude-standard']),
    }).toEqual({ ignored: [], untracked: [] });
  });

  it('cover the lint-deps fixtures, the files of which git tracks', () => {
    // Act + Assert
    expect(
      gitFiles([]).filter((file) =>
        file.startsWith(
          'scripts/lint-deps/fixtures/rules/prisma-only-in-repositories-and-platform-db/packages/core/generated/',
        ),
      ),
    ).toEqual([
      'scripts/lint-deps/fixtures/rules/prisma-only-in-repositories-and-platform-db/packages/core/generated/prisma/client.ts',
    ]);
  });
});
