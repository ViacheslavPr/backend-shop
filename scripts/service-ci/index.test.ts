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
const VALID_TRIGGER = ['paths:', `  - apps/${APP}/**`, 'steps:', `  - uses: ./apps/${APP}/.github/ci`].join('\n');

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repository with one app `demo` whose CI and trigger are given; `undefined` leaves the file out. */
function repoWith(files: { ci?: string | undefined; trigger?: string | undefined; extra?: string[] }): string {
  const root = mkdtempSync(join(tmpdir(), 'service-ci-'));
  roots.push(root);
  write(root, `apps/${APP}/package.json`, JSON.stringify({ name: PACKAGE_NAME }));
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
    ]);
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
