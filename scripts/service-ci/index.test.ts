import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServiceCiFixture } from '../types.ts';
import { serviceCiCall, serviceCiPath, serviceCiProblems, serviceTriggerPath } from './index.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const APP = 'demo';
const CI = serviceCiPath(APP);
const TRIGGER = serviceTriggerPath(APP);
const COMPLETE: ServiceCiFixture = { ci: true, trigger: `jobs:\n  - ${serviceCiCall(APP)}\n` };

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
  write(root, `apps/${APP}/package.json`, '{"name":"@orders/demo"}');
  write(root, '.github/workflows/ci.yml', 'name: ci\n');
  if (fixture.ci) write(root, CI, 'runs:\n  using: composite\n');
  if (fixture.trigger !== undefined) write(root, TRIGGER, fixture.trigger);
  for (const path of fixture.extraWorkflows ?? []) write(root, path, 'name: extra\n');
  return root;
}

describe('serviceCiProblems', () => {
  it('finds no problem in this repository', () => {
    expect(serviceCiProblems(REPO_ROOT)).toEqual([]);
  });

  it('accepts an app with its CI and a trigger calling it, so each failure below comes from its one mutation', () => {
    expect(serviceCiProblems(repoWith(COMPLETE))).toEqual([]);
  });

  it('reports a repository with no app, so the check cannot pass vacuously', () => {
    // Arrange
    const root = mkdtempSync(join(tmpdir(), 'service-ci-'));
    roots.push(root);

    // Act / Assert
    expect(serviceCiProblems(root)).toEqual(['apps/: no app found']);
  });

  it.each<[string, ServiceCiFixture, string]>([
    ['an app without its own CI', { ...COMPLETE, ci: false }, `${CI}: missing, every app owns its CI`],
    [
      'an app without a trigger',
      { ...COMPLETE, trigger: undefined },
      `${TRIGGER}: missing, GitHub would never run ${CI}`,
    ],
    [
      'a trigger that does not call the app CI',
      { ...COMPLETE, trigger: 'jobs:\n  - uses: ./apps/other/.github/ci\n' },
      `${TRIGGER}: does not contain "uses: ./apps/${APP}/.github/ci"`,
    ],
    [
      'a workflow that is neither ci.yml nor an app trigger',
      { ...COMPLETE, extraWorkflows: ['.github/workflows/_service.yml'] },
      '.github/workflows/_service.yml: neither ci.yml nor the trigger of an app',
    ],
  ])('reports %s', (_name, fixture, problem) => {
    expect(serviceCiProblems(repoWith(fixture))).toEqual([problem]);
  });
});
