import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockStarts, sectionBodies, tablesOf, withoutFencedCode } from '../markdown/index.ts';
import type { LineText, MarkdownTable, OpenItem, TableRow } from '../types.ts';

// Prints every open item with file:line. A report, not a check: the exit code is always 0.
// Only explicit open markers count: unchecked `- [ ]` boxes, "- Open:" bullets and the items of an "Open questions"
// section, in packages/core/docs/*-plan.md and apps/*/docs/how-it-works.md; in the plans also table rows whose status
// is not done and phases of a phase table without a done row. Decided behaviour ("Decisions and known limits") is not
// open. Fenced code blocks are skipped everywhere.

const PLANS_DIR = 'packages/core/docs';
const PLAN_SUFFIX = '-plan.md';
const APPS_DIR = 'apps';
const HOW_IT_WORKS = 'docs/how-it-works.md';

/** The section title whose content is open by definition. */
const OPEN_SECTION = /^open questions\b/i;
const STATUS_HEADER = /^status$/i;
/** A done cell: `done…`, `**done**`, `✅ done`, or a check mark alone. Emphasis and backticks are ignored. */
const DONE_STATUS = /^(✅|✔️?|done\b)/i;
const EMPHASIS = /[*_`]/g;
/** A phase id cell: `O1`, or `O1 ✅` for the row that marks the phase done. */
const PHASE_CELL = /^([A-Z]+\d+)( ✅)?$/u;
const UNCHECKED_BOX = /^\s*[-*] \[ \]\s+/;
/** A section block that starts with a checked box (its bullet already stripped). */
const CHECKED_BOX_TEXT = /^\[[xX]\]\s/;
const OPEN_BULLET = /^\s*[-*] open:\s*/i;
const MAX_TEXT_LENGTH = 160;
const ELLIPSIS = '…';
export const NO_OPEN_ITEMS = 'No open items.';

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_TEXT_LENGTH ? flat : `${flat.slice(0, MAX_TEXT_LENGTH - 1)}${ELLIPSIS}`;
}

function isDone(cell: string): boolean {
  return DONE_STATUS.test(cell.replace(EMPHASIS, '').trim());
}

/** Rows of a table with a status column in its header row, whose status is not done: `[status] first: second`. */
function openStatusRows(table: MarkdownTable, statusColumn: number): LineText[] {
  return table.rows.flatMap(({ line, cells }) => {
    const status = cells[statusColumn] ?? '';
    return isDone(status) ? [] : [{ line, text: `[${status === '' ? 'no status' : status}] ${cells.slice(0, 2).join(': ')}` }];
  });
}

/**
 * A phase table has no status column and marks a finished phase with a `<id> ✅` row. A phase is open unless such a
 * row exists or one of its rows has a done cell. A table without any `<id> ✅` row is not a phase table.
 */
function openPhaseRows(table: MarkdownTable): LineText[] {
  const phases = table.rows.map((row) => ({ row, match: PHASE_CELL.exec(row.cells[0] ?? '') }));
  const doneIds = new Set(
    phases.flatMap(({ row, match }) =>
      match !== null && (match[2] !== undefined || row.cells.slice(1).some(isDone)) ? [match[1]] : [],
    ),
  );
  if (!phases.some(({ match }) => match?.[2] !== undefined)) {
    return [];
  }
  const firstRows = new Map<string, TableRow>();
  phases.forEach(({ row, match }) => {
    if (match !== null && match[2] === undefined && !firstRows.has(match[1] ?? '')) firstRows.set(match[1] ?? '', row);
  });
  return [...firstRows]
    .filter(([id]) => !doneIds.has(id))
    .map(([id, row]) => ({ line: row.line, text: `[open] ${id}: ${row.cells[1] ?? ''}` }));
}

function openTableRows(lines: readonly string[]): LineText[] {
  return tablesOf(lines).flatMap((table) => {
    const statusColumn = table.header.findIndex((cell) => STATUS_HEADER.test(cell));
    return statusColumn === -1 ? openPhaseRows(table) : openStatusRows(table, statusColumn);
  });
}

function markedLines(lines: readonly string[], marker: RegExp): LineText[] {
  return lines.flatMap((line, index) => (marker.test(line) ? [{ line: index + 1, text: line.replace(marker, '') }] : []));
}

/** The items of the matching sections; a checked `- [x]` item is done. */
function sectionItems(lines: readonly string[], title: RegExp): LineText[] {
  return sectionBodies(lines, title)
    .flatMap((body) => blockStarts(lines, body))
    .filter(({ text }) => !CHECKED_BOX_TEXT.test(text));
}

/** The first item of each line: a box or an Open: bullet inside Open questions is found twice. */
function onePerLine(items: readonly LineText[]): LineText[] {
  const firstByLine = new Map<number, LineText>();
  for (const item of items) {
    if (!firstByLine.has(item.line)) firstByLine.set(item.line, item);
  }
  return [...firstByLine.values()];
}

/** The open markers every document may carry: unchecked boxes, Open: bullets, Open questions items. */
function markedItems(lines: readonly string[]): LineText[] {
  return [...markedLines(lines, UNCHECKED_BOX), ...markedLines(lines, OPEN_BULLET), ...sectionItems(lines, OPEN_SECTION)];
}

/** A plan's open items: its markers and its open status and phase rows. */
function planItems(lines: readonly string[]): LineText[] {
  return [...openTableRows(lines), ...markedItems(lines)];
}

function itemsOf(root: string, file: string, extract: (lines: readonly string[]) => LineText[]): OpenItem[] {
  const lines = withoutFencedCode(readFileSync(join(root, file), 'utf8').split('\n'));
  return onePerLine(extract(lines))
    .toSorted((left, right) => left.line - right.line)
    .map(({ line, text }) => ({ file, line, text: shorten(text) }));
}

function planFiles(root: string): string[] {
  const dir = join(root, PLANS_DIR);
  const names = existsSync(dir) ? readdirSync(dir) : [];
  return names.filter((name) => name.endsWith(PLAN_SUFFIX)).toSorted().map((name) => `${PLANS_DIR}/${name}`);
}

function howItWorksFiles(root: string): string[] {
  const dir = join(root, APPS_DIR);
  const apps = existsSync(dir) ? readdirSync(dir).toSorted() : [];
  return apps.map((app) => `${APPS_DIR}/${app}/${HOW_IT_WORKS}`).filter((file) => existsSync(join(root, file)));
}

/** Every open item under `root`, plans first, each file's items in line order. */
export function findOpenItems(root: string): OpenItem[] {
  return [
    ...planFiles(root).flatMap((file) => itemsOf(root, file, planItems)),
    ...howItWorksFiles(root).flatMap((file) => itemsOf(root, file, markedItems)),
  ];
}

/** One `file:line  text` line per item, or NO_OPEN_ITEMS. */
export function formatOpenItems(items: readonly OpenItem[]): string {
  return items.length === 0 ? NO_OPEN_ITEMS : items.map(({ file, line, text }) => `${file}:${String(line)}  ${text}`).join('\n');
}

/** The repository root: two folders above this file. */
const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));

if (import.meta.main) {
  console.log(formatOpenItems(findOpenItems(process.argv[2] ?? REPOSITORY_ROOT)));
}
