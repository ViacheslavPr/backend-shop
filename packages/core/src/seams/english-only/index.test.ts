import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The repository is English only (user's rule). Cyrillic may appear only where it is the input a test is about
// (byte length vs character length, non-ASCII rejection, Unicode round trips). Every such file is listed in
// ALLOWED_CYRILLIC with its reason and the exact sorted list of Cyrillic runs it contains, so any other Russian word,
// even on an allowed line, fails. Cyrillic in a file path fails too.
// Scope: every file `git ls-files --cached --others --exclude-standard` lists (tracked, plus untracked files that are
// not ignored), so the test needs a git checkout with its .git directory; without one `git` fails and so does the test.
// Limit: only literal Cyrillic characters are seen. Escaped forms (`\u043a` in code, `&#1082;` in HTML, percent
// encoding) are not decoded. This file relies on that: it writes its own Cyrillic as `\u` escapes, so it contains no
// Cyrillic characters and needs no entry of its own.

interface AllowedCyrillic {
  readonly reason: string;
  /** Every Cyrillic run (`/\p{Script=Cyrillic}+/gu`) of the file, sorted. */
  readonly runs: readonly string[];
}

interface RepositoryFile {
  readonly path: string;
  readonly text: string;
}

const KLYUCH = '\u043a\u043b\u044e\u0447';
const ANNA_RU = '\u0410\u043d\u043d\u0430';
const KLAVIATURA = '\u041a\u043b\u0430\u0432\u0438\u0430\u0442\u0443\u0440\u0430';
const ZHE_LOWER = '\u0436';
const ZHE_UPPER = '\u0416';
const CHE_UPPER = '\u0427';

/** Deliberate non-English test inputs, by repository path. A stale entry (other runs, or no file) fails. */
const ALLOWED_CYRILLIC: Readonly<Record<string, AllowedCyrillic>> = {
  'apps/private-api/src/config/index.test.ts': {
    reason: 'a 32-byte key of 16 two-byte letters: long enough in bytes, rejected for not being ASCII',
    runs: [KLYUCH],
  },
  'apps/private-api/src/routes/products/tests/idempotency.test.ts': {
    reason: 'a non-ASCII Idempotency-Key header on POST /products is rejected with 400',
    runs: [KLYUCH],
  },
  'apps/public-api/src/auth/access-token/index.test.ts': {
    reason: 'a multibyte JWT secret: the key is its UTF-8 bytes, not its characters',
    runs: [
      '\u0434\u043b\u044f',
      KLYUCH,
      '\u043f\u043e\u0434\u043f\u0438\u0441\u0438',
      '\u0441\u0435\u043a\u0440\u0435\u0442\u043d\u044b\u0439',
      '\u0442\u043e\u043a\u0435\u043d\u043e\u0432',
    ],
  },
  'apps/public-api/src/auth/authenticate/index.test.ts': {
    reason: 'a Bearer token outside Latin-1 must get the same 401 as any bad token',
    runs: ['\u0422\u041e\u041a\u0415\u041d'],
  },
  'apps/public-api/src/config/index.test.ts': {
    reason: 'JWT_SECRET length is counted in bytes: two-byte letters at the 30/32-byte boundary',
    runs: [ZHE_LOWER],
  },
  'apps/public-api/src/routes/orders/tests/create.test.ts': {
    reason: 'a non-ASCII Idempotency-Key header is rejected with 400',
    runs: [KLYUCH],
  },
  'apps/public-api/src/routes/request-schemas/index.test.ts': {
    reason: 'a non-ASCII Idempotency-Key header is rejected by the request schema',
    runs: [KLYUCH],
  },
  'packages/contracts/src/auth/index.test.ts': {
    reason: 'name limits count characters, not bytes (200/201 two-byte letters); Unicode names are accepted',
    runs: [ANNA_RU, ZHE_UPPER, ZHE_UPPER],
  },
  'packages/contracts/src/catalog/index.test.ts': {
    reason: 'product name limits count characters, not bytes (200/201 two-byte letters); Unicode names are accepted',
    runs: [CHE_UPPER, CHE_UPPER, '\u0427\u0430\u0439', '\u0443\u043b\u0443\u043d'],
  },
  'packages/contracts/src/shared/pagination/index.test.ts': {
    reason: 'an idempotency key with non-ASCII letters is rejected',
    runs: ['\u0437\u0430\u043a\u0430\u0437'],
  },
  'packages/core/prisma/core-schema.test.ts': {
    reason: 'jsonb payload round-trips Unicode text exactly',
    runs: [KLAVIATURA],
  },
  'packages/core/prisma/schema.test.ts': {
    reason: 'text columns store Unicode user and product names (and an internationalised email) unchanged',
    runs: [ANNA_RU, KLAVIATURA, '\u0430\u043d\u043d\u0430', '\u043f\u0440\u0438\u043c\u0435\u0440', '\u0440\u0444'],
  },
  'packages/core/src/platform/process/env/env-schemas/index.test.ts': {
    reason: 'minBytesSecretSchema counts bytes, not characters: two-byte letters at the 6/8-byte boundary',
    runs: [ZHE_LOWER, ZHE_LOWER],
  },
};

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const CYRILLIC_RUN = /\p{Script=Cyrillic}+/gu;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const NUL = '\0';
const GIT_LIST_FILES = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];

/** Tracked files and untracked files that are not ignored, if they exist (a deleted file cannot carry Russian). */
function readRepositoryFiles(root: string = REPO_ROOT): RepositoryFile[] {
  const listing = execFileSync('git', GIT_LIST_FILES, { cwd: root, encoding: 'utf8' });
  return [...new Set(listing.split(NUL))]
    .filter((path) => path !== '' && existsSync(join(root, path)))
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

function cyrillicRuns(text: string): string[] {
  return (text.match(CYRILLIC_RUN) ?? []).toSorted();
}

function contentViolation({ path, text }: RepositoryFile, allowed: Readonly<Record<string, AllowedCyrillic>>): string[] {
  const found = cyrillicRuns(text);
  const expected = (allowed[path]?.runs ?? []).toSorted();
  const isExpected = JSON.stringify(found) === JSON.stringify(expected);
  return isExpected ? [] : [`${path}: Cyrillic ${JSON.stringify(found)}, allowed ${JSON.stringify(expected)}`];
}

/** One message per path with Cyrillic, per file whose Cyrillic differs from its entry, and per stale entry. */
function findViolations(files: readonly RepositoryFile[], allowed: Readonly<Record<string, AllowedCyrillic>>): string[] {
  const paths = new Set(files.map(({ path }) => path));
  const inPaths = files.filter(({ path }) => CYRILLIC.test(path)).map(({ path }) => `${path}: Cyrillic in the path`);
  const inContent = files.flatMap((file) => contentViolation(file, allowed));
  const missing = Object.keys(allowed)
    .filter((path) => !paths.has(path))
    .map((path) => `${path}: allowed but not found`);
  return [...inPaths, ...inContent, ...missing];
}

// Russian test words, escaped like every Cyrillic letter in this file ("privet" and "zakaz").
const RUSSIAN_WORD = '\u043f\u0440\u0438\u0432\u0435\u0442';
const OTHER_RUSSIAN_WORD = '\u0437\u0430\u043a\u0430\u0437';
const DOC_PATH = 'packages/core/docs/plan.md';
const TEST_PATH = 'packages/contracts/src/auth/index.test.ts';
const ONE_WORD: Readonly<Record<string, AllowedCyrillic>> = { [TEST_PATH]: { reason: 'a test input', runs: [RUSSIAN_WORD] } };
const BOTH_WORDS = `["${OTHER_RUSSIAN_WORD}","${RUSSIAN_WORD}"]`;

describe('english-only guard: findViolations', () => {
  it('reports Russian added to a doc that is not allow-listed', () => {
    const files = [{ path: DOC_PATH, text: `# Plan\n\n${RUSSIAN_WORD} world\n` }];

    expect(findViolations(files, {})).toEqual([`${DOC_PATH}: Cyrillic ["${RUSSIAN_WORD}"], allowed []`]);
  });

  it('accepts English-only files and Latin non-ASCII letters', () => {
    const files = [{ path: DOC_PATH, text: '# Plan\n\nNa\u00efve caf\u00e9, \u00d1and\u00fa \u{1F680}\n' }];

    expect(findViolations(files, {})).toEqual([]);
  });

  it('accepts an allow-listed file with exactly its allowed runs', () => {
    const files = [{ path: TEST_PATH, text: `const name = '${RUSSIAN_WORD}';\n` }];

    expect(findViolations(files, ONE_WORD)).toEqual([]);
  });

  it('reports a Russian comment added to an allow-listed file', () => {
    const files = [{ path: TEST_PATH, text: `// ${OTHER_RUSSIAN_WORD}\nconst name = '${RUSSIAN_WORD}';\n` }];

    expect(findViolations(files, ONE_WORD)).toEqual([`${TEST_PATH}: Cyrillic ${BOTH_WORDS}, allowed ["${RUSSIAN_WORD}"]`]);
  });

  it('reports an extra Russian word on an allowed line (same number of lines)', () => {
    const files = [{ path: TEST_PATH, text: `const name = '${RUSSIAN_WORD} ${OTHER_RUSSIAN_WORD}';\n` }];

    expect(findViolations(files, ONE_WORD)).toEqual([`${TEST_PATH}: Cyrillic ${BOTH_WORDS}, allowed ["${RUSSIAN_WORD}"]`]);
  });

  it('reports an allowed word replaced by another Russian word', () => {
    const files = [{ path: TEST_PATH, text: `const name = '${OTHER_RUSSIAN_WORD}';\n` }];

    expect(findViolations(files, ONE_WORD)).toEqual([
      `${TEST_PATH}: Cyrillic ["${OTHER_RUSSIAN_WORD}"], allowed ["${RUSSIAN_WORD}"]`,
    ]);
  });

  it('reports Cyrillic in a file path', () => {
    const files = [{ path: `docs/${RUSSIAN_WORD}.md`, text: '# Plan\n' }];

    expect(findViolations(files, {})).toEqual([`docs/${RUSSIAN_WORD}.md: Cyrillic in the path`]);
  });

  it('reports a stale entry whose file has no Cyrillic left', () => {
    const files = [{ path: TEST_PATH, text: "const name = 'Anna';\n" }];

    expect(findViolations(files, ONE_WORD)).toEqual([`${TEST_PATH}: Cyrillic [], allowed ["${RUSSIAN_WORD}"]`]);
  });

  it('reports a stale entry whose file no longer exists', () => {
    expect(findViolations([], ONE_WORD)).toEqual([`${TEST_PATH}: allowed but not found`]);
  });
});

describe('english-only guard: listing files', () => {
  it('lists tracked and untracked files but not ignored ones', () => {
    const root = mkdtempSync(join(tmpdir(), 'english-only-'));
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: root });
      writeFileSync(join(root, '.gitignore'), 'ignored.md\n');
      writeFileSync(join(root, 'tracked.md'), 'tracked\n');
      writeFileSync(join(root, 'untracked.md'), 'untracked\n');
      writeFileSync(join(root, 'ignored.md'), 'ignored\n');
      execFileSync('git', ['add', '.gitignore', 'tracked.md'], { cwd: root });

      expect(readRepositoryFiles(root).map(({ path }) => path).toSorted()).toEqual(['.gitignore', 'tracked.md', 'untracked.md']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('english-only guard: the repository', () => {
  it('lists the repository files through git', () => {
    const paths = readRepositoryFiles().map(({ path }) => path);

    expect(paths).toContain('packages/core/src/seams/english-only/index.test.ts');
    expect(paths).toContain('README.md');
  });

  it('has Cyrillic only in the allow-listed test inputs', () => {
    expect(findViolations(readRepositoryFiles(), ALLOWED_CYRILLIC)).toEqual([]);
  });
});
