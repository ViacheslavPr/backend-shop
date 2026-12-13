import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServiceCiFixture } from '../types.ts';
import { serviceCiPath, serviceCiProblems, serviceTriggerPath } from './index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const APP = 'demo';
const PACKAGE_NAME = '@orders/demo';
const CI = serviceCiPath(APP);
const TRIGGER = serviceTriggerPath(APP);
const CALL = `uses: ./apps/${APP}/.github/ci`;
const PACKAGE_LINE = `package: '${PACKAGE_NAME}'`;
const COMPLETE: ServiceCiFixture = { ci: true, trigger: `jobs:\n  - with:\n      ${PACKAGE_LINE}\n  - ${CALL}\n` };

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repository with one app `demo` and ci.yml; its CI, trigger and extra workflows as `fixture` says. */
function repoWith(fixture: ServiceCiFixture): string {
  const root = mkdtempSync(join(tmpdir(), 'service-ci-'));
  roots.push(root);
  write(root, `apps/${APP}/package.json`, JSON.stringify({ name: PACKAGE_NAME }));
  write(root, '.github/workflows/ci.yml', 'name: ci\n');
  if (fixture.ci) write(root, CI, 'runs:\n  using: composite\n');
  if (fixture.trigger !== undefined) write(root, TRIGGER, fixture.trigger);
  for (const path of fixture.extraWorkflows ?? []) write(root, path, 'name: extra\n');
  return root;
}

describe('serviceCiProblems', () => {
  it('finds no problem in this repository', () => {
    // Act
    const problems = serviceCiProblems(REPO_ROOT);

    // Assert
    expect(problems).toEqual([]);
  });

  it('accepts an app with its CI and a trigger calling it, so each failure below comes from its one mutation', () => {
    // Arrange
    const root = repoWith(COMPLETE);

    // Act
    const problems = serviceCiProblems(root);

    // Assert
    expect(problems).toEqual([]);
  });

  it('reports a repository with no app, so the check cannot pass vacuously', () => {
    // Arrange
    const root = mkdtempSync(join(tmpdir(), 'service-ci-'));
    roots.push(root);

    // Act
    const problems = serviceCiProblems(root);

    // Assert
    expect(problems).toEqual(['apps/: no app found']);
  });

  it.each<[string, ServiceCiFixture, string]>([
    ['an app without its own CI', { ...COMPLETE, ci: false }, `${CI}: missing, every app owns its CI`],
    [
      'an app without a trigger',
      { ...COMPLETE, trigger: undefined },
      `${TRIGGER}: missing, GitHub would never run ${CI}`,
    ],
    [
      'a trigger that calls another app CI',
      { ...COMPLETE, trigger: `jobs:\n  - with:\n      ${PACKAGE_LINE}\n  - uses: ./apps/other/.github/ci\n` },
      `${TRIGGER}: has no line "${CALL}"`,
    ],
    [
      'a trigger that calls a path only starting with the app CI (ci-old)',
      { ...COMPLETE, trigger: `jobs:\n  - with:\n      ${PACKAGE_LINE}\n  - ${CALL}-old\n` },
      `${TRIGGER}: has no line "${CALL}"`,
    ],
    [
      'a trigger copied from another app that still checks that app package',
      { ...COMPLETE, trigger: `jobs:\n  - with:\n      package: '@orders/worker'\n  - ${CALL}\n` },
      `${TRIGGER}: has no line "${PACKAGE_LINE}"`,
    ],
    [
      'a workflow that is neither ci.yml nor an app trigger',
      { ...COMPLETE, extraWorkflows: ['.github/workflows/_service.yml'] },
      '.github/workflows/_service.yml: neither ci.yml nor the trigger of an app',
    ],
  ])('reports %s', (_name, fixture, expected) => {
    // Arrange
    const root = repoWith(fixture);

    // Act
    const problems = serviceCiProblems(root);

    // Assert
    expect(problems).toEqual([expected]);
  });
});
