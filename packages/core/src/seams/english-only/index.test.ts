import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The repository is English only (user's rule). Cyrillic may appear only where it is the input a test is about
// (byte length vs character length, non-ASCII rejection, Unicode round trips). Every such file is listed in
// ALLOWED_CYRILLIC with its reason and the exact number of lines that carry Cyrillic, so Russian prose added to an
// allowed file still fails. This file itself stays ASCII: its own inputs are built from code points.

interface AllowedCyrillic {
  readonly reason: string;
  /** Lines of the file that contain Cyrillic. */
  readonly lines: number;
}

interface TrackedFile {
  readonly path: string;
  readonly text: string;
}

/** Deliberate non-English test inputs, by repository path. A stale entry (no Cyrillic left, or another count) fails. */
const ALLOWED_CYRILLIC: Readonly<Record<string, AllowedCyrillic>> = {
  'apps/private-api/src/config/index.test.ts': {
    reason: 'a 32-byte key of 16 two-byte letters: long enough in bytes, rejected for not being ASCII',
    lines: 1,
  },
  'apps/public-api/src/auth/access-token/index.test.ts': {
    reason: 'a multibyte JWT secret: the key is its UTF-8 bytes, not its characters',
    lines: 1,
  },
  'apps/public-api/src/auth/authenticate/index.test.ts': {
    reason: 'a Bearer token outside Latin-1 must get the same 401 as any bad token',
    lines: 1,
  },
  'apps/public-api/src/config/index.test.ts': {
    reason: 'JWT_SECRET length is counted in bytes: two-byte letters at the 30/32-byte boundary',
    lines: 1,
  },
  'apps/public-api/src/routes/orders/tests/create.test.ts': {
    reason: 'a non-ASCII Idempotency-Key header is rejected with 400',
    lines: 1,
  },
  'apps/public-api/src/routes/request-schemas/index.test.ts': {
    reason: 'a non-ASCII Idempotency-Key header is rejected by the request schema',
    lines: 1,
  },
  'packages/contracts/src/auth/index.test.ts': {
    reason: 'name limits count characters, not bytes (200/201 two-byte letters); Unicode names are accepted',
    lines: 3,
  },
  'packages/contracts/src/catalog/index.test.ts': {
    reason: 'product name limits count characters, not bytes (200/201 two-byte letters); Unicode names are accepted',
    lines: 3,
  },
  'packages/contracts/src/shared/pagination/index.test.ts': {
    reason: 'an idempotency key with non-ASCII letters is rejected',
    lines: 1,
  },
  'packages/core/prisma/core-schema.test.ts': {
    reason: 'jsonb payload round-trips Unicode text exactly',
    lines: 1,
  },
  'packages/core/prisma/schema.test.ts': {
    reason: 'text columns store Unicode user and product names (and an internationalised email) unchanged',
    lines: 2,
  },
  'packages/core/src/platform/process/env/env-schemas/index.test.ts': {
    reason: 'minBytesSecretSchema counts bytes, not characters: two-byte letters at the 6/8-byte boundary',
    lines: 2,
  },
};

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const CYRILLIC = /\p{Script=Cyrillic}/u;
const NUL = '\0';

/** Every tracked file that still exists in the working tree (a deleted file cannot carry Russian). */
function readTrackedFiles(): TrackedFile[] {
  const listing = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' });
  return listing
    .split(NUL)
    .filter((path) => path !== '' && existsSync(join(REPO_ROOT, path)))
    .map((path) => ({ path, text: readFileSync(join(REPO_ROOT, path), 'utf8') }));
}

function countCyrillicLines(text: string): number {
  return text.split('\n').filter((line) => CYRILLIC.test(line)).length;
}

/** One message per file whose Cyrillic is not exactly what the allow-list expects, and per stale entry. */
function findViolations(files: readonly TrackedFile[], allowed: Readonly<Record<string, AllowedCyrillic>>): string[] {
  const found = new Map(files.map(({ path, text }) => [path, countCyrillicLines(text)]));
  const unexpected = [...found]
    .filter(([path, lines]) => lines !== (allowed[path]?.lines ?? 0))
    .map(([path, lines]) => `${path}: ${lines} line(s) with Cyrillic, allowed ${allowed[path]?.lines ?? 0}`);
  const missing = Object.keys(allowed)
    .filter((path) => !found.has(path))
    .map((path) => `${path}: allowed but not tracked`);
  return [...unexpected, ...missing];
}

// Built from code points so this file stays ASCII: "privet" and "zakaz" in Russian.
const RUSSIAN_WORD = String.fromCodePoint(0x43f, 0x440, 0x438, 0x432, 0x435, 0x442);
const OTHER_RUSSIAN_WORD = String.fromCodePoint(0x437, 0x430, 0x43a, 0x430, 0x437);
const DOC_PATH = 'packages/core/docs/plan.md';
const TEST_PATH = 'packages/contracts/src/auth/index.test.ts';
const ONE_LINE: Readonly<Record<string, AllowedCyrillic>> = { [TEST_PATH]: { reason: 'a test input', lines: 1 } };

describe('english-only guard: findViolations', () => {
  it('reports Russian added to a doc that is not allow-listed', () => {
    const files = [{ path: DOC_PATH, text: `# Plan\n\n${RUSSIAN_WORD} world\n` }];

    expect(findViolations(files, {})).toEqual([`${DOC_PATH}: 1 line(s) with Cyrillic, allowed 0`]);
  });

  it('accepts English-only files and Latin non-ASCII letters', () => {
    const files = [{ path: DOC_PATH, text: '# Plan\n\nNaïve café, Ñandú \u{1F680}\n' }];

    expect(findViolations(files, {})).toEqual([]);
  });

  it('accepts an allow-listed file with exactly its allowed number of Cyrillic lines', () => {
    const files = [{ path: TEST_PATH, text: `const name = '${RUSSIAN_WORD}';\n` }];

    expect(findViolations(files, ONE_LINE)).toEqual([]);
  });

  it('reports a Russian comment added to an allow-listed file (one line more than allowed)', () => {
    const files = [{ path: TEST_PATH, text: `// ${OTHER_RUSSIAN_WORD}\nconst name = '${RUSSIAN_WORD}';\n` }];

    expect(findViolations(files, ONE_LINE)).toEqual([`${TEST_PATH}: 2 line(s) with Cyrillic, allowed 1`]);
  });

  it('reports a stale entry whose file has no Cyrillic left', () => {
    const files = [{ path: TEST_PATH, text: "const name = 'Anna';\n" }];

    expect(findViolations(files, ONE_LINE)).toEqual([`${TEST_PATH}: 0 line(s) with Cyrillic, allowed 1`]);
  });

  it('reports a stale entry whose file is no longer tracked', () => {
    expect(findViolations([], ONE_LINE)).toEqual([`${TEST_PATH}: allowed but not tracked`]);
  });
});

describe('english-only guard: the repository', () => {
  it('lists the tracked files through git', () => {
    const paths = readTrackedFiles().map(({ path }) => path);

    expect(paths).toContain('packages/core/src/seams/constants/index.test.ts');
    expect(paths).toContain('README.md');
  });

  it('has Cyrillic only in the allow-listed test inputs', () => {
    expect(findViolations(readTrackedFiles(), ALLOWED_CYRILLIC)).toEqual([]);
  });
});
