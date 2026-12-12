import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Every meaningful number has one named source (F19). Three rules over every `const NAME = <number expression>`:
// (a) the same name and value in two files is a copy that can drift; (b) a known concept (CONCEPTS) is declared only
// in its owner, and neither its value in the same unit nor a name its aliases match appears under an unregistered
// name; (c) vitest configs take their numbers from the shared options instead of writing them inline.

/** Exceptions to rule (a); each entry must say why the copy is unavoidable. */
const ALLOWED_DUPLICATES: readonly string[] = [];

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const SCANNED_SOURCE_ROOTS = ['packages', 'apps'];
const PRISMA_DIR = 'packages/core/prisma/';
const VITEST_CONFIG = 'vitest.config.ts';
const SHARED_VITEST_OPTIONS = 'vitest.shared.mts';
const SKIPPED_DIRS = new Set(['node_modules', 'generated', 'dist']);

const NUMBER = String.raw`\d[\d_]*(?:\.\d+)?n?`;
const NUMERIC_EXPRESSION = String.raw`-?${NUMBER}(?:\s*[-+*/]\s*-?${NUMBER})*`;
/** `[export] const NAME[: type] = <expression of number literals> [as const][;]`, one per line. */
const NUMERIC_CONST = new RegExp(
  String.raw`^[ \t]*(?:export\s+)?const\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(${NUMERIC_EXPRESSION})\s*(?:as\s+const\s*)?(?:;|(?=[ \t]*(?:\/\/.*)?$))`,
  'gm',
);
/** An option written as a number literal (`testTimeout: 30_000`) instead of taken from the shared options. */
const INLINE_NUMERIC_OPTION = /^\s*(\w+)\s*:\s*-?\d/gm;

/**
 * Name suffixes that carry a unit. A round number is a copy of a concept only in the same unit: `LOOP_WAIT_MS =
 * 10_000` copies a 10 s timeout, `PRICE_MINOR = 1_000` copies nothing.
 */
const UNIT_SUFFIXES = new Set(['MS', 'SECONDS', 'BYTES', 'LENGTH', 'STATUS', 'QUANTITY', 'LIMIT', 'SIZE', 'ITEMS', 'PORT']);
const HTTP_STATUS = 'STATUS';
const REGISTRY_HINT = 'a copy of a known number: import the owner, or register it in CONCEPTS';

const CONTRACTS = 'packages/contracts/src/';
const CORE = 'packages/core/src/';
const STATUS = `${CORE}platform/http/request/status/index.ts`;
const TIMEOUTS = `${CORE}testing/timeouts/index.ts`;
const TIME = `${CORE}shared/time/index.ts`;
const REDIS_CLIENT = `${CORE}platform/cache/redis-client/index.ts`;
const WORKER_CONFIG = 'apps/worker/src/config/index.ts';
const MARK_EVENT = 'apps/worker/src/outbox/store/mark-event/index.ts';

interface SourceFile {
  readonly path: string;
  readonly text: string;
}

interface Declaration {
  readonly path: string;
  readonly name: string;
  readonly value: number;
}

/** A named number with the one file allowed to declare it. */
interface Concept extends Declaration {
  /** Other names of this concept, guarded whatever their value: how a 0 or 1 concept is recognised under a new name. */
  readonly aliases?: RegExp;
  /** The unit when the name has no unit suffix (`OK`, `NOT_FOUND` are statuses). */
  readonly unit?: string;
  /** A value no unrelated number has by chance: under any name it is a copy. */
  readonly isDistinctive?: boolean;
}

/**
 * Known concepts and their owners. Entries sharing a value and a unit are different concepts that happen to be equal
 * (two 10 s timeouts): registering both is what lets a new copy under a third name in that unit fail.
 */
const CONCEPTS: readonly Concept[] = [
  { name: 'INT4_MAX', value: 2_147_483_647, path: `${CONTRACTS}shared/limits/index.ts`, isDistinctive: true },
  { name: 'EVENT_VERSION', value: 1, path: `${CONTRACTS}events/index.ts`, aliases: /VERSION$/ },
  { name: 'BODY_LIMIT_BYTES', value: 1_048_576, path: `${CORE}testing/http/body-limit/index.ts`, isDistinctive: true },
  { name: 'MAX_ORDER_QUANTITY', value: 10_000, path: `${CONTRACTS}orders/order/index.ts` },
  { name: 'HTTP_SHUTDOWN_TIMEOUT_MS', value: 10_000, path: `${CORE}platform/process/env/env-schemas/index.ts` },
  { name: 'TEST_WAIT_MS', value: 10_000, path: TIMEOUTS },
  { name: 'MAX_ORDER_ITEMS', value: 50, path: `${CONTRACTS}orders/order/index.ts` },
  { name: 'DEFAULT_BATCH_SIZE', value: 50, path: WORKER_CONFIG },
  { name: 'LEVEL_ERROR', value: 50, path: `${CORE}testing/http/log-levels/index.ts` },
  { name: 'MAX_IDEMPOTENCY_KEY_LENGTH', value: 200, path: `${CONTRACTS}shared/pagination/index.ts` },
  { name: 'MAX_USER_NAME_LENGTH', value: 200, path: `${CONTRACTS}auth/index.ts` },
  { name: 'MAX_PRODUCT_NAME_LENGTH', value: 200, path: `${CONTRACTS}catalog/index.ts` },
  { name: 'OK', value: 200, path: STATUS, unit: HTTP_STATUS },
  { name: 'HEALTH_POLL_MS', value: 200, path: `${CORE}testing/http/wait-for-health/index.ts` },
  { name: 'REDIS_COMMAND_TIMEOUT_MS', value: 200, path: REDIS_CLIENT },
  { name: 'RECONNECT_STEP_MS', value: 200, path: REDIS_CLIENT },
  { name: 'CREATED', value: 201, path: STATUS, unit: HTTP_STATUS },
  { name: 'NO_CONTENT', value: 204, path: STATUS, unit: HTTP_STATUS },
  { name: 'BAD_REQUEST', value: 400, path: STATUS, unit: HTTP_STATUS },
  { name: 'CLIENT_ERROR_MIN_STATUS', value: 400, path: STATUS },
  { name: 'MIN_ERROR_STATUS', value: 400, path: `${CONTRACTS}shared/problem/index.ts` },
  { name: 'UNAUTHORIZED', value: 401, path: STATUS, unit: HTTP_STATUS },
  { name: 'NOT_FOUND', value: 404, path: STATUS, unit: HTTP_STATUS },
  { name: 'CONFLICT', value: 409, path: STATUS, unit: HTTP_STATUS },
  { name: 'UNPROCESSABLE_ENTITY', value: 422, path: STATUS, unit: HTTP_STATUS },
  { name: 'INTERNAL_SERVER_ERROR', value: 500, path: STATUS, unit: HTTP_STATUS },
  { name: 'SERVICE_UNAVAILABLE', value: 503, path: STATUS, unit: HTTP_STATUS },
  { name: 'DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS', value: 1, path: `${CORE}platform/http/errors/classify-error/index.ts`, aliases: /RETRY_AFTER/ },
  { name: 'SERVER_ERROR_MIN_STATUS', value: 500, path: STATUS },
  { name: 'MAX_CURSOR_LENGTH', value: 500, path: `${CONTRACTS}shared/pagination/index.ts` },
  { name: 'LAST_ERROR_MAX_LENGTH', value: 500, path: 'apps/worker/src/shared/describe-failure/index.ts' },
  { name: 'TIMEOUT_SLACK_MS', value: 500, path: TIMEOUTS },
  { name: 'MAX_ERROR_STATUS', value: 599, path: `${CONTRACTS}shared/problem/index.ts`, isDistinctive: true },
  { name: 'MS_PER_SECOND', value: 1_000, path: TIME },
  { name: 'CLOCK_SLACK_MS', value: 1_000, path: TIMEOUTS },
  { name: 'DEFAULT_POLL_INTERVAL_MS', value: 1_000, path: WORKER_CONFIG },
  { name: 'CLEANUP_BATCH_SIZE', value: 1_000, path: 'apps/worker/src/outbox/store/delete-processed/index.ts' },
  { name: 'REDIS_CONNECT_TIMEOUT_MS', value: 1_000, path: REDIS_CLIENT },
  { name: 'CACHE_PING_TIMEOUT_MS', value: 750, path: `${CORE}platform/cache/ping-cache/index.ts` },
  { name: 'DATABASE_PING_TIMEOUT_MS', value: 1_500, path: `${CORE}platform/db/ping-database/index.ts` },
  { name: 'DATABASE_CONNECT_TIMEOUT_MS', value: 3_000, path: `${CORE}platform/db/create-prisma-client/index.ts` },
  { name: 'CONNECT_TIMEOUT_PAST_MAX_WAIT_MS', value: 500, path: `${CORE}platform/db/create-prisma-client/index.ts` },
  { name: 'SECONDS_PER_HOUR', value: 3_600, path: TIME, isDistinctive: true },
  { name: 'SECONDS_PER_DAY', value: 86_400, path: TIME, isDistinctive: true },
  { name: 'MS_PER_DAY', value: 86_400_000, path: TIME, isDistinctive: true },
  { name: 'MS_PER_MINUTE', value: 60_000, path: TIME },
  { name: 'MS_PER_HOUR', value: 3_600_000, path: TIME, isDistinctive: true },
  { name: 'HOURS_PER_DAY', value: 24, path: TIME },
  { name: 'ACCESS_TOKEN_TTL_SECONDS', value: 900, path: 'apps/public-api/src/auth/access-token/index.ts' },
  { name: 'TEST_POLL_MS', value: 20, path: TIMEOUTS },
  { name: 'DEFAULT_PAGE_LIMIT', value: 20, path: `${CONTRACTS}shared/pagination/index.ts` },
  { name: 'TEST_RACE_MS', value: 5_000, path: TIMEOUTS },
  { name: 'TEST_PROCESS_WAIT_MS', value: 15_000, path: TIMEOUTS },
  { name: 'TEST_CLI_TIMEOUT_MS', value: 20_000, path: TIMEOUTS },
  { name: 'TEST_TX_TIMEOUT_MS', value: 20_000, path: TIMEOUTS },
  { name: 'TEST_TIMEOUT_MS', value: 30_000, path: SHARED_VITEST_OPTIONS },
  { name: 'BATCH_TRANSACTION_TIMEOUT_MS', value: 30_000, path: 'apps/worker/src/outbox/processing/process-batch/index.ts' },
  { name: 'MAX_FAILURE_BACKOFF_MS', value: 30_000, path: 'apps/worker/src/outbox/processing/worker-loop/index.ts' },
  { name: 'DEFAULT_SHUTDOWN_TIMEOUT_MS', value: 35_000, path: WORKER_CONFIG },
  { name: 'HOOK_TIMEOUT_MS', value: 60_000, path: SHARED_VITEST_OPTIONS },
  { name: 'MAX_POLL_INTERVAL_MS', value: 60_000, path: WORKER_CONFIG },
  { name: 'DEFAULT_MAX_ATTEMPTS', value: 10, path: WORKER_CONFIG },
  { name: 'DEFAULT_OUTBOX_RETENTION_DAYS', value: 7, path: WORKER_CONFIG },
  { name: 'MAX_OUTBOX_RETENTION_DAYS', value: 365, path: WORKER_CONFIG },
  { name: 'RETRY_BASE_DELAY_SECONDS', value: 2, path: MARK_EVENT },
  { name: 'MAX_RETRY_DELAY_SECONDS', value: 600, path: MARK_EVENT },
  { name: 'LOCK_HOLD_LIMIT_MS', value: 60_000, path: 'apps/worker/src/testing/outbox-lock/index.ts' },
  { name: 'BASE_DEFAULT_PORT', value: 3_000, path: `${CORE}testing/env/parse-base/index.ts` },
  { name: 'DEFAULT_PORT', value: 3_000, path: 'apps/public-api/src/config/index.ts' },
  { name: 'DEFAULT_PORT', value: 3_001, path: 'apps/private-api/src/config/index.ts' },
];

function tsFilesUnder(dir: string): string[] {
  return readdirSync(`${REPO_ROOT}${dir}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : tsFilesUnder(`${path}/`);
    }
    return path.endsWith('.ts') ? [path] : [];
  });
}

// This core test scans the whole repo on purpose: a copy and its original may live in different packages.
/** `<root>/<package>/<suffix>` for every package and app that has it. */
function packagePaths(suffix: string): string[] {
  return SCANNED_SOURCE_ROOTS.flatMap((root) =>
    readdirSync(`${REPO_ROOT}${root}`, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${root}/${entry.name}/${suffix}`)
      .filter((path) => existsSync(`${REPO_ROOT}${path}`)),
  );
}

function scannedPaths(): string[] {
  const prismaFiles = readdirSync(`${REPO_ROOT}${PRISMA_DIR}`).filter((name) => name.endsWith('.ts'));
  return [
    ...packagePaths('src/').flatMap(tsFilesUnder),
    ...prismaFiles.map((name) => `${PRISMA_DIR}${name}`),
    ...packagePaths(VITEST_CONFIG),
    SHARED_VITEST_OPTIONS,
  ];
}

/** Value of a `+ - * /` expression of number literals (already matched by NUMERIC_EXPRESSION), `*` and `/` first. */
function evaluate(expression: string): number {
  const compact = expression.replaceAll(/[\s_n]/g, '');
  return compact.split(/(?<=\d)(?=[-+])/).reduce((sum, term) => sum + evaluateProduct(term), 0);
}

function evaluateProduct(term: string): number {
  const [first = '', ...factors] = term.split(/(?=[*/])/);
  return factors.reduce(
    (product, factor) => (factor.startsWith('*') ? product * Number(factor.slice(1)) : product / Number(factor.slice(1))),
    Number(first),
  );
}

function declarationsIn(files: readonly SourceFile[]): Declaration[] {
  return files.flatMap((file) =>
    [...file.text.matchAll(NUMERIC_CONST)].map(([, name, expression]) => ({
      path: file.path,
      name: String(name),
      value: evaluate(String(expression)),
    })),
  );
}

/** Rule (a): `NAME = value` → files declaring it, for every pair found in more than one file. */
function duplicateDeclarations(files: readonly SourceFile[]): Record<string, string[]> {
  const filesByDeclaration = new Map<string, Set<string>>();
  for (const { path, name, value } of declarationsIn(files)) {
    const key = `${name} = ${String(value)}`;
    filesByDeclaration.set(key, (filesByDeclaration.get(key) ?? new Set()).add(path));
  }
  const duplicates = [...filesByDeclaration].filter(([key, paths]) => paths.size > 1 && !ALLOWED_DUPLICATES.includes(key));
  return Object.fromEntries(duplicates.map(([key, paths]) => [key, [...paths].sort()]));
}

function describeDeclaration({ path, name, value }: Declaration): string {
  return `${path}: ${name} = ${String(value)}`;
}

function isSameDeclaration(a: Declaration, b: Declaration): boolean {
  return a.name === b.name && a.value === b.value && a.path === b.path;
}

/** The unit a name ends in (`WAIT_MS` → `MS`), if its last segment is one. */
function unitOfName(name: string): string | undefined {
  const suffix = name.slice(name.lastIndexOf('_') + 1);
  return UNIT_SUFFIXES.has(suffix) ? suffix : undefined;
}

function isSameUnit(declaration: Declaration, concept: Concept): boolean {
  const unit = unitOfName(declaration.name);
  return unit !== undefined && unit === (concept.unit ?? unitOfName(concept.name));
}

function isValueCopy(declaration: Declaration, concept: Concept): boolean {
  return concept.value === declaration.value && (concept.isDistinctive === true || isSameUnit(declaration, concept));
}

function isCopyOf(declaration: Declaration, concept: Concept): boolean {
  const isNameCopy = concept.name === declaration.name || concept.aliases?.test(declaration.name) === true;
  return isNameCopy || isValueCopy(declaration, concept);
}

/** Declarations that copy a known concept (by name, alias, or value in its unit) and are no concept themselves. */
function conceptCopies(files: readonly SourceFile[], concepts: readonly Concept[]): string[] {
  const copies = declarationsIn(files).filter(
    (declaration) =>
      concepts.some((concept) => isCopyOf(declaration, concept)) &&
      !concepts.some((concept) => isSameDeclaration(concept, declaration)),
  );
  return copies.map(describeDeclaration);
}

/** Rule (b): copies of a known concept, then concepts their owner does not declare. */
function registryViolations(files: readonly SourceFile[], concepts: readonly Concept[]): string[] {
  const declarations = declarationsIn(files);
  const missing = concepts.filter((concept) => !declarations.some((declaration) => isSameDeclaration(concept, declaration)));
  return [...conceptCopies(files, concepts), ...missing.map((concept) => `${describeDeclaration(concept)} (registered, not declared)`)];
}

/** Rule (c): `path: option` for every option of a vitest config written as a number literal. */
function inlineNumericOptions(files: readonly SourceFile[]): string[] {
  return files.flatMap((file) => [...file.text.matchAll(INLINE_NUMERIC_OPTION)].map(([, option]) => `${file.path}: ${String(option)}`));
}

function readSources(paths: readonly string[]): SourceFile[] {
  return paths.map((path) => ({ path, text: readFileSync(`${REPO_ROOT}${path}`, 'utf8') }));
}

describe('one named source per number (scanner)', () => {
  it('reports a name and value declared in two files, whatever the digit grouping and export', () => {
    const files = [
      { path: 'a.ts', text: 'export const LIMIT = 10_000;\nconst OTHER = 1;' },
      { path: 'b.ts', text: '  const LIMIT = 10000;\nconst OTHER = 2;' },
    ];

    expect(duplicateDeclarations(files)).toEqual({ 'LIMIT = 10000': ['a.ts', 'b.ts'] });
  });

  it('ignores one name with two values, two names with one value and a repeat inside one file', () => {
    const files = [
      { path: 'a.ts', text: 'const WAIT_MS = 10;\nconst POLL_MS = 20;\nconst POLL_MS = 20;' },
      { path: 'b.ts', text: 'const WAIT_MS = 15;\nconst STEP_MS = 20;' },
    ];

    expect(duplicateDeclarations(files)).toEqual({});
  });

  it('reads typed consts, `as const`, a missing semicolon, a trailing comment and expressions of literals', () => {
    const text = [
      'export const TYPED: number = 5;',
      'const NARROWED = 6 as const;',
      'const BARE = 7',
      'const COMMENTED = 8 // why',
      'const DAY_MS = 24 * 60 * 60 * 1_000;',
      'const MIXED = 2 + 3 * 4 - 10 / 5;',
      'const NEGATIVE = -1;',
    ].join('\n');

    expect(declarationsIn([{ path: 'a.ts', text }])).toEqual([
      { path: 'a.ts', name: 'TYPED', value: 5 },
      { path: 'a.ts', name: 'NARROWED', value: 6 },
      { path: 'a.ts', name: 'BARE', value: 7 },
      { path: 'a.ts', name: 'COMMENTED', value: 8 },
      { path: 'a.ts', name: 'DAY_MS', value: 86_400_000 },
      { path: 'a.ts', name: 'MIXED', value: 12 },
      { path: 'a.ts', name: 'NEGATIVE', value: -1 },
    ]);
  });

  it('skips consts that are not pure number literals: names, calls, strings, objects', () => {
    const text = [
      'const DERIVED = 2 * BASE_MS;',
      'const CALLED = Number(5);',
      "const TEXT = '5';",
      'const SHAPE = { limit: 5 };',
      'const TRAILING = 5 + x;',
      'let MUTABLE = 5;',
    ].join('\n');

    expect(declarationsIn([{ path: 'a.ts', text }])).toEqual([]);
  });

  it('reports the same product of literals written in two files under one name', () => {
    const files = [
      { path: 'a.ts', text: 'const DAY_MS = 24 * 60 * 60 * 1000;' },
      { path: 'b.ts', text: 'const DAY_MS = 86_400_000;' },
    ];

    expect(duplicateDeclarations(files)).toEqual({ 'DAY_MS = 86400000': ['a.ts', 'b.ts'] });
  });
});

describe('one named source per number (registry of known concepts)', () => {
  const concepts: readonly Concept[] = [
    { name: 'MAX_ITEMS', value: 50, path: 'limits.ts' },
    { name: 'BATCH_SIZE', value: 50, path: 'worker.ts' },
    { name: 'VERSION', value: 1, path: 'events.ts', aliases: /VERSION$/ },
  ];

  it('accepts every concept in its owner, a value shared by two registered concepts and unrelated numbers', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 5 * 10;\nconst RETRIES = 3;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'other.ts', text: 'const FIRST_ID = 1;\nconst PAGE = 20;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([]);
  });

  it('reports a concept value under another name, and a concept name outside its owner', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 50;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'route.test.ts', text: 'const ORDER_ITEMS: number = 50 as const' },
      { path: 'decode.ts', text: 'const VERSION = 1;' },
    ];

    expect(registryViolations(files, concepts)).toEqual(['route.test.ts: ORDER_ITEMS = 50', 'decode.ts: VERSION = 1']);
  });

  it('guards a 0 or 1 concept by name only: another name with value 1 is not a copy', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 50;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'exit.ts', text: 'export const EXIT_FAILURE = 1;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([]);
  });

  it('reports a 0 or 1 concept under a name its aliases match, whatever the value', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 50;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'decode.ts', text: 'const SUPPORTED_EVENT_VERSION = 1;\nconst LEGACY_VERSION = 2;' },
    ];

    expect(registryViolations(files, concepts)).toEqual(['decode.ts: SUPPORTED_EVENT_VERSION = 1', 'decode.ts: LEGACY_VERSION = 2']);
  });

  it('matches a value only in the unit of the concept, unless the value is distinctive', () => {
    const unitConcepts: readonly Concept[] = [
      { name: 'TEST_WAIT_MS', value: 10_000, path: 'timeouts.ts' },
      { name: 'NOT_FOUND', value: 404, path: 'status.ts', unit: HTTP_STATUS },
      { name: 'INT4_MAX', value: 2_147_483_647, path: 'limits.ts', isDistinctive: true },
    ];
    const text = [
      'const LOOP_WAIT_MS = 10_000;',
      'const BIG_QUANTITY = 10_000;',
      'const EXPECTED_STATUS = 404;',
      'const MISSING_ROUTE_MS = 404;',
      'const TOO_BIG = 2_147_483_647;',
    ].join('\n');

    expect(conceptCopies([{ path: 'a.test.ts', text }], unitConcepts)).toEqual([
      'a.test.ts: LOOP_WAIT_MS = 10000',
      'a.test.ts: EXPECTED_STATUS = 404',
      'a.test.ts: TOO_BIG = 2147483647',
    ]);
  });

  it('reports a registered concept its owner no longer declares, or declares with another value', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 60;' },
      { path: 'worker.ts', text: 'const OTHER = 2;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([
      'limits.ts: MAX_ITEMS = 60',
      'limits.ts: MAX_ITEMS = 50 (registered, not declared)',
      'worker.ts: BATCH_SIZE = 50 (registered, not declared)',
    ]);
  });
});

describe('one named source per number (vitest configs)', () => {
  it('reports an option written as a number literal', () => {
    const text = 'export default defineConfig({\n  test: {\n    testTimeout: 30_000,\n    hookTimeout: -1,\n  },\n});';

    expect(inlineNumericOptions([{ path: 'vitest.config.ts', text }])).toEqual([
      'vitest.config.ts: testTimeout',
      'vitest.config.ts: hookTimeout',
    ]);
  });

  it('accepts options taken from the shared object and non-numeric options', () => {
    const text = "test: {\n    include: ['src/**/*.test.ts'],\n    fileParallelism: false,\n    ...sharedTestOptions,\n  },";

    expect(inlineNumericOptions([{ path: 'vitest.config.ts', text }])).toEqual([]);
  });
});

describe('one named source per number (repository)', () => {
  const paths = scannedPaths();
  const files = readSources(paths);

  it('scans the sources of every package and app and the prisma folder', () => {
    expect(paths).toEqual(expect.arrayContaining([
      'packages/contracts/src/shared/limits/index.ts',
      'packages/core/src/platform/process/lifecycle/exit-codes/index.ts',
      'apps/public-api/src/auth/access-token/index.ts',
      'apps/private-api/src/config/index.ts',
      'apps/worker/src/config/index.ts',
      'packages/core/prisma/schema.test.ts',
    ]));
  });

  it('also scans every vitest config and the shared vitest options', () => {
    expect(paths).toEqual(expect.arrayContaining([
      'packages/contracts/vitest.config.ts',
      'packages/core/vitest.config.ts',
      'apps/public-api/vitest.config.ts',
      'apps/private-api/vitest.config.ts',
      'apps/worker/vitest.config.ts',
      SHARED_VITEST_OPTIONS,
    ]));
  });

  it('declares no `const NAME = <number>` in more than one file', () => {
    expect(duplicateDeclarations(files)).toEqual({});
  });

  it('declares every known concept only in its owner, and its value under no unregistered name', () => {
    expect(registryViolations(files, CONCEPTS), REGISTRY_HINT).toEqual([]);
  });

  it('the registry reports SUPPORTED_EVENT_VERSION = 1 in the worker as a copy of EVENT_VERSION', () => {
    const copy = { path: 'apps/worker/src/events/decode-event/index.ts', text: 'const SUPPORTED_EVENT_VERSION = 1;' };

    expect(conceptCopies([copy], CONCEPTS)).toEqual(['apps/worker/src/events/decode-event/index.ts: SUPPORTED_EVENT_VERSION = 1']);
  });

  it('the registry lets PRICE_MINOR = 1000 pass and reports LOOP_WAIT_MS = 10_000 as a copy of a 10 s timeout', () => {
    const file = { path: 'a.test.ts', text: 'const PRICE_MINOR = 1000;\nconst LOOP_WAIT_MS = 10_000;' };

    expect(conceptCopies([file], CONCEPTS)).toEqual(['a.test.ts: LOOP_WAIT_MS = 10000']);
  });

  it('writes no vitest option as a number literal: every config takes them from the shared options', () => {
    expect(inlineNumericOptions(readSources(packagePaths(VITEST_CONFIG)))).toEqual([]);
  });
});
