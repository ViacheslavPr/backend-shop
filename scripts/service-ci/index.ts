import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Every app owns its CI in apps/<app>/.github/ci/action.yml. GitHub runs workflows only from the root
// .github/workflows/, so each app also has a trigger there, .github/workflows/<app>.yml, that calls its CI.

const APPS_DIR = 'apps';
const WORKFLOWS_DIR = '.github/workflows';
/** The root workflow that is not an app's trigger. */
const MAIN_WORKFLOW = 'ci.yml';
const WORKFLOW_EXTENSION = '.yml';

/** The path of an app's own CI action, from the repository root. */
export function serviceCiPath(app: string): string {
  return `${APPS_DIR}/${app}/.github/ci/action.yml`;
}

/** The path of an app's trigger workflow, from the repository root. */
export function serviceTriggerPath(app: string): string {
  return `${WORKFLOWS_DIR}/${app}${WORKFLOW_EXTENSION}`;
}

function readText(root: string, path: string): string | undefined {
  const file = join(root, path);
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

/** The apps under `root`: folders of apps/ with a package.json, with their package names, sorted by folder. */
function appsOf(root: string): { app: string; packageName: string }[] {
  const dir = join(root, APPS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'package.json')))
    .map((entry) => entry.name)
    .sort()
    .map((app) => {
      const manifest: unknown = JSON.parse(readFileSync(join(dir, app, 'package.json'), 'utf8'));
      const name = typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'name') : undefined;
      return { app, packageName: typeof name === 'string' ? name : '' };
    });
}

function ciProblems(root: string, app: string, packageName: string): string[] {
  const path = serviceCiPath(app);
  const text = readText(root, path);
  if (text === undefined) return [`${path}: missing, every app owns its CI`];
  const required = [
    'using: composite',
    `pnpm --filter ${packageName} run tsc`,
    `pnpm --filter ${packageName} run test`,
    `dockerfile: ${APPS_DIR}/${app}/Dockerfile`,
  ];
  return required.filter((line) => !text.includes(line)).map((line) => `${path}: does not contain "${line}"`);
}

function triggerProblems(root: string, app: string): string[] {
  const path = serviceTriggerPath(app);
  const text = readText(root, path);
  if (text === undefined) return [`${path}: missing, GitHub would never run ${serviceCiPath(app)}`];
  const required = [`uses: ./${APPS_DIR}/${app}/.github/ci`, `- ${APPS_DIR}/${app}/**`];
  return required.filter((line) => !text.includes(line)).map((line) => `${path}: does not contain "${line}"`);
}

function orphanWorkflows(root: string, apps: ReadonlySet<string>): string[] {
  const dir = join(root, WORKFLOWS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file !== MAIN_WORKFLOW && !apps.has(file.slice(0, -WORKFLOW_EXTENSION.length)))
    .sort()
    .map((file) => `${WORKFLOWS_DIR}/${file}: neither ${MAIN_WORKFLOW} nor the trigger of an app`);
}

/** Every way the CI layout under `root` breaks the one-CI-per-app rule; empty when it holds. */
export function serviceCiProblems(root: string): string[] {
  const apps = appsOf(root);
  return [
    ...apps.flatMap(({ app, packageName }) => [...ciProblems(root, app, packageName), ...triggerProblems(root, app)]),
    ...orphanWorkflows(root, new Set(apps.map(({ app }) => app))),
  ];
}
