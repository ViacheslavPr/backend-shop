import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { serviceCiPath, serviceCiProblems, serviceTriggerPath } from './index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const APP = 'demo';
const PACKAGE_NAME = '@orders/demo';
const VALID_CI = [
  'runs:',
  '  using: composite',
  '  steps:',
  `    - run: pnpm --filter ${PACKAGE_NAME} run tsc`,
  `    - run: pnpm --filter ${PACKAGE_NAME} run test`,
  `      dockerfile: apps/${APP}/Dockerfile`,
].join('\n');
const SHARED_PATHS = ['  - packages/**', '  - .github/actions/**'];
const VALID_TRIGGER = ['paths:', `  - apps/${APP}/**`, ...SHARED_PATHS, 'steps:', `  - uses: ./apps/${APP}/.github/ci`].join(
  '\n',
);
/** A second app `base` that `demo` may depend on, complete with its own CI and trigger. */
const BASE = 'base';
const BASE_PACKAGE = '@orders/base';
const BASE_CI = VALID_CI.replaceAll(PACKAGE_NAME, BASE_PACKAGE).replaceAll(`apps/${APP}/`, `apps/${BASE}/`);
const BASE_TRIGGER = VALID_TRIGGER.replaceAll(`apps/${APP}/`, `apps/${BASE}/`);
const ACTION = 'setup';
const DEPENDABOT_LISTING = `    directories:\n      - /\n      - /.github/actions/${ACTION}\n`;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

interface RepoFiles {
  ci?: string | undefined;
  trigger?: string | undefined;
  extra?: string[];
  /** Adds the app `base` and makes `demo` depend on it (devDependencies). */
  dependsOnBase?: boolean;
  /** Adds the shared action `.github/actions/setup`, listed in dependabot.yml unless this is false. */
  sharedAction?: { listed: boolean };
}

/** A repository with one app `demo` whose CI and trigger are given; `undefined` leaves the file out. */
function repoWith(files: RepoFiles): string {
  const root = mkdtempSync(join(tmpdir(), 'service-ci-'));
  roots.push(root);
  const devDependencies = files.dependsOnBase === true ? { [BASE_PACKAGE]: 'workspace:*' } : {};
  write(root, `apps/${APP}/package.json`, JSON.stringify({ name: PACKAGE_NAME, devDependencies }));
  if (files.dependsOnBase === true) {
    write(root, `apps/${BASE}/package.json`, JSON.stringify({ name: BASE_PACKAGE }));
    write(root, serviceCiPath(BASE), BASE_CI);
    write(root, serviceTriggerPath(BASE), BASE_TRIGGER);
  }
  if (files.sharedAction !== undefined) {
    write(root, `.github/actions/${ACTION}/action.yml`, 'runs:\n  using: composite\n');
    write(root, '.github/dependabot.yml', files.sharedAction.listed ? DEPENDABOT_LISTING : 'version: 2\n');
  }
  write(root, '.github/workflows/ci.yml', 'name: ci\n');
  if (files.ci !== undefined) write(root, serviceCiPath(APP), files.ci);
  if (files.trigger !== undefined) write(root, serviceTriggerPath(APP), files.trigger);
  for (const path of files.extra ?? []) write(root, path, 'name: extra\n');
  return root;
}

describe('serviceCiProblems', () => {
  it('finds no problem in this repository: every app has its own CI and a root trigger calling it', () => {
    // Act
    const problems = serviceCiProblems(REPO_ROOT);

    // Assert
    expect(problems).toEqual([]);
  });

  it('reports a repository with no app, so the check on this repository cannot pass vacuously', () => {
    // Arrange
    const root = mkdtempSync(join(tmpdir(), 'service-ci-'));
    roots.push(root);

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual(['apps/: no app found']);
  });

  it('accepts an app with a complete CI and trigger', () => {
    // Arrange
    const root = repoWith({ ci: VALID_CI, trigger: VALID_TRIGGER });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([]);
  });

  it('reports an app without its own CI', () => {
    // Arrange
    const root = repoWith({ ci: undefined, trigger: VALID_TRIGGER });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([`apps/${APP}/.github/ci/action.yml: missing, every app owns its CI`]);
  });

  it('reports a CI that does not test the app or build its image', () => {
    // Arrange: tests another package, builds no image.
    const root = repoWith({
      ci: ['runs:', '  using: composite', '    - run: pnpm --filter @orders/other run tsc'].join('\n'),
      trigger: VALID_TRIGGER,
    });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([
      `apps/${APP}/.github/ci/action.yml: does not contain "pnpm --filter ${PACKAGE_NAME} run tsc"`,
      `apps/${APP}/.github/ci/action.yml: does not contain "pnpm --filter ${PACKAGE_NAME} run test"`,
      `apps/${APP}/.github/ci/action.yml: does not contain "dockerfile: apps/${APP}/Dockerfile"`,
    ]);
  });

  it('reports an app whose CI GitHub would never run: no trigger', () => {
    // Arrange
    const root = repoWith({ ci: VALID_CI, trigger: undefined });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([
      `.github/workflows/${APP}.yml: missing, GitHub would never run apps/${APP}/.github/ci/action.yml`,
    ]);
  });

  it('reports a trigger that neither calls the app CI nor watches the app folder', () => {
    // Arrange
    const root = repoWith({ ci: VALID_CI, trigger: 'steps:\n  - run: echo\n' });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([
      `.github/workflows/${APP}.yml: does not contain "uses: ./apps/${APP}/.github/ci"`,
      `.github/workflows/${APP}.yml: does not contain "- apps/${APP}/**"`,
      `.github/workflows/${APP}.yml: does not contain "- packages/**"`,
      `.github/workflows/${APP}.yml: does not contain "- .github/actions/**"`,
    ]);
  });

  it('reports a trigger that does not watch an app the app depends on: its change would skip this CI', () => {
    // Arrange: demo depends on base, but demo's trigger watches only its own folder.
    const root = repoWith({ ci: VALID_CI, trigger: VALID_TRIGGER, dependsOnBase: true });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([`.github/workflows/${APP}.yml: does not contain "- apps/${BASE}/**"`]);
  });

  it('accepts a trigger that watches the app it depends on', () => {
    // Arrange
    const trigger = VALID_TRIGGER.replace(`  - apps/${APP}/**`, `  - apps/${APP}/**\n  - apps/${BASE}/**`);
    const root = repoWith({ ci: VALID_CI, trigger, dependsOnBase: true });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([]);
  });

  it('reports a shared action dependabot.yml does not list: its pinned actions would never be updated', () => {
    // Arrange
    const root = repoWith({ ci: VALID_CI, trigger: VALID_TRIGGER, sharedAction: { listed: false } });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([
      `.github/dependabot.yml: does not list /.github/actions/${ACTION}, so its pinned actions get no updates`,
    ]);
  });

  it('accepts a shared action dependabot.yml lists', () => {
    // Arrange
    const root = repoWith({ ci: VALID_CI, trigger: VALID_TRIGGER, sharedAction: { listed: true } });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([]);
  });

  it('reports a root workflow that is neither ci.yml nor an app trigger, such as a leftover shared workflow', () => {
    // Arrange
    const root = repoWith({ ci: VALID_CI, trigger: VALID_TRIGGER, extra: ['.github/workflows/_service.yml'] });

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual([
      '.github/workflows/_service.yml: neither ci.yml nor the trigger of an app',
    ]);
  });
});
