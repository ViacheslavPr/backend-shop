import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Every app owns its CI in apps/<app>/.github/ci/action.yml. GitHub runs workflows only from the root
// .github/workflows/, so each app also has a trigger there, .github/workflows/<app>.yml, that calls its CI. Which
// pushes run it is decided by .github/actions/affected from pnpm's dependency graph, not checked here. The checks
// are plain text matches: a layout guard, not a YAML parser.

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

/** The line a trigger must hold to run the app's CI. */
export function serviceCiCall(app: string): string {
  return `uses: ./${APPS_DIR}/${app}/.github/ci`;
}

/** The apps under `root`: folders of apps/ with a package.json, sorted. */
function appsOf(root: string): string[] {
  const dir = join(root, APPS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'package.json')))
    .map((entry) => entry.name)
    .sort();
}

function appProblems(root: string, app: string): string[] {
  const ci = serviceCiPath(app);
  const trigger = serviceTriggerPath(app);
  const problems = existsSync(join(root, ci)) ? [] : [`${ci}: missing, every app owns its CI`];
  if (!existsSync(join(root, trigger))) return [...problems, `${trigger}: missing, GitHub would never run ${ci}`];
  const call = serviceCiCall(app);
  const calls = readFileSync(join(root, trigger), 'utf8').includes(call);
  return calls ? problems : [...problems, `${trigger}: does not contain "${call}"`];
}

function orphanWorkflows(root: string, apps: readonly string[]): string[] {
  const dir = join(root, WORKFLOWS_DIR);
  if (!existsSync(dir)) return [];
  const allowed = new Set([MAIN_WORKFLOW, ...apps.map((app) => `${app}${WORKFLOW_EXTENSION}`)]);
  return readdirSync(dir)
    .filter((file) => !allowed.has(file))
    .sort()
    .map((file) => `${WORKFLOWS_DIR}/${file}: neither ${MAIN_WORKFLOW} nor the trigger of an app`);
}

/** Every way the CI layout under `root` breaks the one-CI-per-app rule; empty when it holds. */
export function serviceCiProblems(root: string): string[] {
  const apps = appsOf(root);
  if (apps.length === 0) return [`${APPS_DIR}/: no app found`];
  return [...apps.flatMap((app) => appProblems(root, app)), ...orphanWorkflows(root, apps)];
}
