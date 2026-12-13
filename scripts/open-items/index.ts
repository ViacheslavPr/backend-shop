import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Heading, MarkdownTable, OpenItem, TableRow } from '../types.ts';

// Prints every open item of the planning documents with file:line. A report, not a check: the exit code is always 0.
// Sources: packages/core/docs/*-plan.md (table rows whose status is not done, phases of a phase table without a done
// row, unchecked `- [ ]` boxes, "Open:" bullets, the "Open questions" and "Not in this plan" sections) and the
// "Open points" section of apps/*/docs/how-it-works.md. Fenced code blocks are skipped everywhere.

const PLANS_DIR = 'packages/core/docs';
const PLAN_SUFFIX = '-plan.md';
const APPS_DIR = 'apps';
const HOW_IT_WORKS = 'docs/how-it-works.md';

/** Section titles whose content is open by definition. */
const PLAN_OPEN_SECTION = /^(open questions|not in this plan)\b/i;
const APP_OPEN_SECTION = /^open points\b/i;
const STATUS_HEADER = /^status$/i;
/** A done cell: `done…`, `**done**`, `✅ done`, or a check mark alone. Emphasis and backticks are ignored. */
const DONE_STATUS = /^(✅|✔️?|done\b)/i;
const EMPHASIS = /[*_`]/g;
/** A phase id cell: `O1`, or `O1 ✅` for the row that marks the phase done. */
const PHASE_CELL = /^([A-Z]+\d+)( ✅)?$/u;
const FENCE = /^\s*(```|~~~)/;
const UNCHECKED_BOX = /^\s*[-*] \[ \]\s+/;
const OPEN_BULLET = /^\s*[-*] open:\s*/i;
const BULLET = /^[-*] /;
const HEADING = /^(#{1,6})\s+(.*)$/;
const TABLE_SEPARATOR = /^\|[\s:|-]+\|$/;
const MAX_TEXT_LENGTH = 160;
const ELLIPSIS = '…';
export const NO_OPEN_ITEMS = 'No open items.';

function headingOf(line: string): Heading | undefined {
  const match = HEADING.exec(line);
  return match === null ? undefined : { level: match[1]?.length ?? 0, title: (match[2] ?? '').trim() };
}

function cellsOf(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_TEXT_LENGTH ? flat : `${flat.slice(0, MAX_TEXT_LENGTH - 1)}${ELLIPSIS}`;
}

function isDone(cell: string): boolean {
  return DONE_STATUS.test(cell.replace(EMPHASIS, '').trim());
}

/** The tables of a file: each one's header cells and its body rows (1-based line, cells), separator excluded. */
function tablesOf(lines: readonly string[]): MarkdownTable[] {
  const tables: MarkdownTable[] = [];
  let current: MarkdownTable | undefined;
  lines.forEach((line, index) => {
    const isRow = line.trim().startsWith('|');
    const next = (lines[index + 1] ?? '').trim();
    if (!isRow) {
      current = undefined;
      return;
    }
    if (current === undefined) {
      // A table starts only with a header row followed by its separator row.
      current = TABLE_SEPARATOR.test(next) ? { header: cellsOf(line), rows: [] } : undefined;
      tables.push(...(current === undefined ? [] : [current]));
      return;
    }
    current.rows.push(...(TABLE_SEPARATOR.test(line.trim()) ? [] : [{ line: index + 1, cells: cellsOf(line) }]));
  });
  return tables;
}

/** Rows of a table with a status column in its header row, whose status is not done: `[status] first: second`. */
function openStatusRows(table: MarkdownTable, statusColumn: number): { line: number; text: string }[] {
  return table.rows.flatMap(({ line, cells }) => {
    const status = cells[statusColumn] ?? '';
    return isDone(status) ? [] : [{ line, text: `[${status === '' ? 'no status' : status}] ${cells.slice(0, 2).join(': ')}` }];
  });
}

/**
 * A phase table has no status column and marks a finished phase with a `<id> ✅` row. A phase is open unless such a
 * row exists or one of its rows has a done cell. A table without any `<id> ✅` row is not a phase table.
 */
function openPhaseRows(table: MarkdownTable): { line: number; text: string }[] {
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

function openTableRows(lines: readonly string[]): { line: number; text: string }[] {
  return tablesOf(lines).flatMap((table) => {
    const statusColumn = table.header.findIndex((cell) => STATUS_HEADER.test(cell));
    return statusColumn === -1 ? openPhaseRows(table) : openStatusRows(table, statusColumn);
  });
}

function markedLines(lines: readonly string[], marker: RegExp): { line: number; text: string }[] {
  return lines.flatMap((line, index) => (marker.test(line) ? [{ line: index + 1, text: line.replace(marker, '') }] : []));
}

/** Line indexes of the body of every section whose title matches, up to the next heading of the same or a higher level. */
function sectionBodies(lines: readonly string[], title: RegExp): number[][] {
  const bodies: number[][] = [];
  let open: { level: number; body: number[] } | undefined;
  lines.forEach((line, index) => {
    const heading = headingOf(line);
    if (heading !== undefined && (open === undefined || heading.level <= open.level)) {
      open = title.test(heading.title) ? { level: heading.level, body: [] } : undefined;
      bodies.push(...(open === undefined ? [] : [open.body]));
      return;
    }
    open?.body.push(index);
  });
  return bodies;
}

/** The start of each block in a section: every bullet, or, when there is none, every paragraph's first line. */
function blockStarts(lines: readonly string[], body: readonly number[]): { line: number; text: string }[] {
  const bullets = body.filter((index) => BULLET.test(lines[index] ?? ''));
  const startsParagraph = (index: number): boolean =>
    index === body[0] || (lines[index - 1] ?? '').trim() === '' || headingOf(lines[index - 1] ?? '') !== undefined;
  const isText = (index: number): boolean => (lines[index] ?? '').trim() !== '' && headingOf(lines[index] ?? '') === undefined;
  const paragraphs = body.filter((index) => isText(index) && startsParagraph(index));
  const starts = bullets.length > 0 ? bullets : paragraphs;
  return starts.map((index) => ({ line: index + 1, text: blockText(lines, index) }));
}

/** A block's text: its first line and the continuation lines up to the next blank line, bullet or heading. */
function blockText(lines: readonly string[], start: number): string {
  const ends = (line: string): boolean => line.trim() === '' || BULLET.test(line) || headingOf(line) !== undefined;
  const end = lines.findIndex((line, index) => index > start && ends(line));
  return lines.slice(start, end === -1 ? undefined : end).join(' ').replace(BULLET, '');
}

function sectionItems(lines: readonly string[], title: RegExp): { line: number; text: string }[] {
  return sectionBodies(lines, title).flatMap((body) => blockStarts(lines, body));
}

function planItems(lines: readonly string[]): { line: number; text: string }[] {
  return [
    ...openTableRows(lines),
    ...markedLines(lines, UNCHECKED_BOX),
    ...markedLines(lines, OPEN_BULLET),
    ...sectionItems(lines, PLAN_OPEN_SECTION),
  ];
}

/** The lines with every fenced code block (fences included) blanked, so line numbers stay put. */
function withoutFencedCode(lines: readonly string[]): string[] {
  let inFence = false;
  return lines.map((line) => {
    const fence = FENCE.test(line);
    const blank = inFence || fence;
    inFence = fence ? !inFence : inFence;
    return blank ? '' : line;
  });
}

function itemsOf(root: string, file: string, extract: (lines: readonly string[]) => { line: number; text: string }[]): OpenItem[] {
  const lines = withoutFencedCode(readFileSync(join(root, file), 'utf8').split('\n'));
  return extract(lines)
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
    ...howItWorksFiles(root).flatMap((file) => itemsOf(root, file, (lines) => sectionItems(lines, APP_OPEN_SECTION))),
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
