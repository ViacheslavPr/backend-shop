import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Every app owns its CI in apps/<app>/.github/ci/action.yml. GitHub runs workflows only from the root
// .github/workflows/, so each app also has a trigger there, .github/workflows/<app>.yml, that calls its CI and
// watches the app, every app it depends on, the shared packages and the shared CI steps. The checks are plain
// text matches: a layout guard, not a YAML parser.

const APPS_DIR = 'apps';
const WORKFLOWS_DIR = '.github/workflows';
/** The root workflow that is not an app's trigger. */
const MAIN_WORKFLOW = 'ci.yml';
const WORKFLOW_EXTENSION = '.yml';
const ACTIONS_DIR = '.github/actions';
const DEPENDABOT_PATH = '.github/dependabot.yml';
/** The paths every app trigger watches besides its own folder: the shared packages and the shared CI steps. */
const SHARED_TRIGGER_PATHS = ['packages/**', `${ACTIONS_DIR}/**`];
const WORKSPACE_SCOPE = '@orders/';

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

interface App {
  readonly app: string;
  readonly packageName: string;
  /** The `@orders/*` packages of its dependencies and devDependencies. */
  readonly workspaceDeps: readonly string[];
}

function stringKeys(value: unknown): string[] {
  return typeof value === 'object' && value !== null ? Object.keys(value) : [];
}

/** The apps under `root`: folders of apps/ with a package.json, with their package names, sorted by folder. */
function appsOf(root: string): App[] {
  const dir = join(root, APPS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'package.json')))
    .map((entry) => entry.name)
    .sort()
    .map((app) => {
      const manifest: unknown = JSON.parse(readFileSync(join(dir, app, 'package.json'), 'utf8'));
      const field = (key: string): unknown =>
        typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, key) : undefined;
      const name = field('name');
      const workspaceDeps = [...stringKeys(field('dependencies')), ...stringKeys(field('devDependencies'))].filter(
        (dep) => dep.startsWith(WORKSPACE_SCOPE),
      );
      return { app, packageName: typeof name === 'string' ? name : '', workspaceDeps };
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

/** The app folders whose changes must run `app`'s CI: its own and those of the apps it depends on. */
function watchedApps(app: App, apps: readonly App[]): string[] {
  const dependedOn = apps.filter((other) => app.workspaceDeps.includes(other.packageName)).map((other) => other.app);
  return [app.app, ...dependedOn];
}

function triggerProblems(root: string, app: App, apps: readonly App[]): string[] {
  const path = serviceTriggerPath(app.app);
  const text = readText(root, path);
  if (text === undefined) return [`${path}: missing, GitHub would never run ${serviceCiPath(app.app)}`];
  const required = [
    `uses: ./${APPS_DIR}/${app.app}/.github/ci`,
    ...watchedApps(app, apps).map((watched) => `- ${APPS_DIR}/${watched}/**`),
    ...SHARED_TRIGGER_PATHS.map((shared) => `- ${shared}`),
  ];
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

/** Shared composite actions Dependabot does not watch: it reads only the directories dependabot.yml lists. */
function unwatchedActions(root: string): string[] {
  const dir = join(root, ACTIONS_DIR);
  if (!existsSync(dir)) return [];
  const config = readText(root, DEPENDABOT_PATH) ?? '';
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !config.includes(`- /${ACTIONS_DIR}/${entry.name}\n`))
    .map((entry) => `${DEPENDABOT_PATH}: does not list /${ACTIONS_DIR}/${entry.name}, so its pinned actions get no updates`)
    .sort();
}

/** Every way the CI layout under `root` breaks the one-CI-per-app rule; empty when it holds. */
export function serviceCiProblems(root: string): string[] {
  const apps = appsOf(root);
  if (apps.length === 0) return [`${APPS_DIR}/: no app found`];
  return [
    ...apps.flatMap((app) => [
      ...ciProblems(root, app.app, app.packageName),
      ...triggerProblems(root, app, apps),
    ]),
    ...orphanWorkflows(root, new Set(apps.map(({ app }) => app))),
    ...unwatchedActions(root),
  ];
}
