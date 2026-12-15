import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise, format } from 'dependency-cruiser';
import extractDepcruiseOptions from 'dependency-cruiser/config-utl/extract-depcruise-options';
import type { ICruiseResult } from 'dependency-cruiser';
import type { LintDepsReport } from '../types.ts';

// `pnpm lint:deps`: the import rules of .dependency-cruiser.cjs over every package and app. It also fails when a
// TypeScript file on disk was not cruised: without a working parser dependency-cruiser reads 0 files and reports
// success, which is how the first attempt (typescript 7.0, no swc) looked green.

/** The rules file, at the repository root (absolute: dependency-cruiser resolves a bare name as a package). */
const CONFIG_FILE = fileURLToPath(new URL('../../.dependency-cruiser.cjs', import.meta.url));
/** Folders every root has; each app's src/ is added per app. */
const FIXED_FOLDERS = ['packages/contracts/src', 'packages/core/src', 'packages/core/prisma'];
const APPS_DIR = 'apps';
const APP_SOURCE = 'src';
const TYPESCRIPT_FILE = /\.ts$/;
/** Never cruised: the same paths as the config's `exclude`. */
const SKIPPED_DIRS: ReadonlySet<string> = new Set(['node_modules', 'fixtures', '.vitest']);
const EXIT_OK = 0;
const EXIT_FAILED = 1;

function existingDir(root: string, folder: string): boolean {
  return statSync(join(root, folder), { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** The folders cruised under `root`, relative to it: the fixed ones and `apps/<app>/src`, those that exist. */
export function cruisedFolders(root: string): string[] {
  const apps = existingDir(root, APPS_DIR) ? readdirSync(join(root, APPS_DIR)).toSorted() : [];
  const appFolders = apps.map((app) => `${APPS_DIR}/${app}/${APP_SOURCE}`);
  return [...FIXED_FOLDERS, ...appFolders].filter((folder) => existingDir(root, folder));
}

function typescriptFilesIn(root: string, folder: string): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : typescriptFilesIn(root, path);
    }
    return TYPESCRIPT_FILE.test(entry.name) ? [path] : [];
  });
}

/** TypeScript files on disk that the cruise did not read, sorted. */
export function uncruisedFiles(onDisk: readonly string[], cruised: readonly string[]): string[] {
  const seen = new Set(cruised);
  return onDisk.filter((file) => !seen.has(file)).toSorted();
}

/** Each violation of a cruise as `<rule>: <from> → <to>`, sorted. */
function foundIn(result: ICruiseResult): string[] {
  return result.summary.violations.map(({ rule, from, to }) => `${rule.name}: ${from} → ${to}`).toSorted();
}

function resultOf(output: ICruiseResult | string): ICruiseResult {
  if (typeof output === 'string') {
    throw new TypeError('dependency-cruiser returned text where a cruise result was expected');
  }
  return output;
}

/** Cruises `root` with the repository's rules: the violations as text and every TypeScript file it did not read. */
export async function lintDeps(root: string): Promise<LintDepsReport> {
  const folders = cruisedFolders(root);
  const options = await extractDepcruiseOptions(CONFIG_FILE);
  const result = resultOf((await cruise(folders, { ...options, validate: true, baseDir: root })).output);
  const report = await format(result, { outputType: 'err' });
  const onDisk = folders.flatMap((folder) => typescriptFilesIn(root, folder));
  const missed = uncruisedFiles(
    onDisk,
    result.modules.map(({ source }) => source),
  );
  const text = typeof report.output === 'string' ? report.output : JSON.stringify(report.output);
  return { violations: result.summary.violations.length, found: foundIn(result), text, missed };
}

function exitCodeOf(report: LintDepsReport): number {
  return report.violations === 0 && report.missed.length === 0 ? EXIT_OK : EXIT_FAILED;
}

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));

if (import.meta.main) {
  const root = process.argv[2] ?? REPOSITORY_ROOT;
  process.chdir(root);
  const report = await lintDeps(root);
  console.log(report.text);
  for (const file of report.missed) {
    console.error(`not cruised (is dependency-cruiser's TypeScript parser installed?): ${file}`);
  }
  process.exitCode = exitCodeOf(report);
}
