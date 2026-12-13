import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NO_OPEN_ITEMS, findOpenItems, formatOpenItems } from './index.ts';
import type { ScriptRun } from '../types.ts';

const FIXTURE_REPO = fileURLToPath(new URL('fixtures/repo/', import.meta.url));
const EMPTY_REPO = fileURLToPath(new URL('fixtures/empty/', import.meta.url));
const SCRIPT = fileURLToPath(new URL('index.ts', import.meta.url));
const ALPHA = 'packages/core/docs/2026-01-01-alpha-plan.md';
const BETA = 'packages/core/docs/2026-01-02-beta-plan.md';
const GAMMA = 'packages/core/docs/2026-01-03-gamma-plan.md';
const DELTA = 'packages/core/docs/2026-01-04-delta-plan.md';
const DEMO = 'apps/demo/docs/how-it-works.md';

const EXPECTED_ITEMS = [
  { file: ALPHA, line: 8, text: '[in progress] A2: Second problem' },
  { file: ALPHA, line: 9, text: '[no status] A3: Third problem' },
  { file: ALPHA, line: 17, text: 'An unchecked box' },
  { file: ALPHA, line: 18, text: 'a bullet marked open' },
  { file: ALPHA, line: 21, text: 'Where does the thing live?' },
  { file: ALPHA, line: 22, text: 'Who owns the other thing?' },
  { file: ALPHA, line: 26, text: 'Still open, nested deeper.' },
  // Beta: done written as **done**, ✅ done and ✅; the status column only from the header row; fenced code skipped;
  // a block stops at a heading, and a heading is never an item.
  { file: BETA, line: 8, text: '[🟡 in progress] B4: Emoji in progress' },
  { file: BETA, line: 24, text: 'A question that ends at the heading' },
  { file: BETA, line: 26, text: 'Another question.' },
  // Gamma: a phase table without a status column; a phase is done by a `<id> ✅` row or a done cell.
  { file: GAMMA, line: 5, text: '[open] G0: Decisions' },
  { file: GAMMA, line: 8, text: '[open] G2: Ship it' },
  // Delta: only an escaped pipe is not a cell border (GFM), an unmatched backtick swallows nothing; a fence closes only on its own marker; a `- [x]`
  // in Open questions is done; an item marked twice (box or Open: inside Open questions) is listed once.
  { file: DELTA, line: 7, text: '[open] D3: Still `x|y` open' },
  { file: DELTA, line: 8, text: "[open] D4: don't ` here" },
  { file: DELTA, line: 17, text: 'An unchecked box in the open questions' },
  { file: DELTA, line: 18, text: 'an Open bullet in the open questions' },
  { file: DELTA, line: 19, text: 'A plain question' },
  // Demo: the same open markers as a plan (no status tables); "Decisions and known limits" is decided, not open.
  { file: DEMO, line: 4, text: 'An unchecked box in a doc.' },
  { file: DEMO, line: 5, text: 'a bullet marked open in a doc' },
  // 200 characters in the fixture: cut to 159 plus an ellipsis, 160 in all.
  { file: DEMO, line: 16, text: `**Long point.** ${'y'.repeat(143)}…` },
];

function run(root: string): ScriptRun {
  const result = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout };
}

describe('findOpenItems', () => {
  it('finds only open markers (open status rows, open phases, unchecked boxes, Open: bullets, Open questions), with file:line', () => {
    // Act
    const items = findOpenItems(FIXTURE_REPO);

    // Assert
    expect(items).toEqual(EXPECTED_ITEMS);
  });

  it('finds nothing where there are no plans and no apps', () => {
    // Act + Assert
    expect(findOpenItems(EMPTY_REPO)).toEqual([]);
  });
});

describe('formatOpenItems', () => {
  it('prints one `file:line  text` line per item', () => {
    // Act + Assert
    expect(formatOpenItems([{ file: 'a.md', line: 3, text: 'one' }, { file: 'b.md', line: 10, text: 'two' }])).toBe(
      'a.md:3  one\nb.md:10  two',
    );
  });
});

describe('open-items script', () => {
  it('prints one file:line line per item and exits 0', () => {
    // Act
    const result = run(FIXTURE_REPO);

    // Assert
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${EXPECTED_ITEMS.map(({ file, line, text }) => `${file}:${String(line)}  ${text}`).join('\n')}\n`);
  });

  it('prints that nothing is open and still exits 0 when there is nothing to report', () => {
    // Act
    const result = run(EMPTY_REPO);

    // Assert
    expect(result).toEqual({ status: 0, stdout: `${NO_OPEN_ITEMS}\n` });
  });
});
