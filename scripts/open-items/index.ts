import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Heading, OpenItem, StatusTable } from '../types.ts';

// Prints every open item of the planning documents with file:line. A report, not a check: the exit code is always 0.
// Sources: packages/core/docs/*-plan.md (table rows whose status is not done, unchecked `- [ ]` boxes, "Open:" bullets,
// the "Open questions" and "Not in this plan" sections) and the "Open points" section of apps/*/docs/how-it-works.md.

const PLANS_DIR = 'packages/core/docs';
const PLAN_SUFFIX = '-plan.md';
const APPS_DIR = 'apps';
const HOW_IT_WORKS = 'docs/how-it-works.md';

// `(?!\p{L})` instead of `\b`: JavaScript's `\b` knows only ASCII letters, so it never ends a Russian word.
/** Section titles whose content is open by definition (plans are written in English or Russian). */
const PLAN_OPEN_SECTION = /^(open questions|not in this plan|открытые вопросы|не в этом плане)(?!\p{L})/iu;
const APP_OPEN_SECTION = /^open points(?!\p{L})/iu;
const STATUS_HEADER = /^(status|статус)$/iu;
const DONE_STATUS = /^(done|сделано)(?!\p{L})/iu;
const UNCHECKED_BOX = /^\s*[-*] \[ \]\s+/;
const OPEN_BULLET = /^\s*[-*] (open|открыто):\s*/iu;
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

function statusTableOf(row: string): StatusTable | undefined {
  const statusColumn = cellsOf(row).findIndex((cell) => STATUS_HEADER.test(cell));
  return statusColumn === -1 ? undefined : { statusColumn };
}

/** A table row's item when its status cell is not done: `[status] first cell: second cell`. */
function openRowText(row: string, table: StatusTable): string | undefined {
  const cells = cellsOf(row);
  const status = cells[table.statusColumn] ?? '';
  if (DONE_STATUS.test(status)) {
    return undefined;
  }
  return `[${status === '' ? 'no status' : status}] ${cells.slice(0, 2).join(': ')}`;
}

/** Rows of every table that has a status column, whose status is not done. */
function openTableRows(lines: readonly string[]): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  let table: StatusTable | undefined;
  lines.forEach((line, index) => {
    const isRow = line.trim().startsWith('|');
    if (!isRow || TABLE_SEPARATOR.test(line.trim())) {
      table = isRow ? table : undefined;
      return;
    }
    const text = table === undefined ? undefined : openRowText(line, table);
    table ??= statusTableOf(line);
    found.push(...(text === undefined ? [] : [{ line: index + 1, text }]));
  });
  return found;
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
  const startsParagraph = (index: number): boolean => index === body[0] || (lines[index - 1] ?? '').trim() === '';
  const paragraphs = body.filter((index) => (lines[index] ?? '').trim() !== '' && startsParagraph(index));
  const starts = bullets.length > 0 ? bullets : paragraphs;
  return starts.map((index) => ({ line: index + 1, text: blockText(lines, index) }));
}

/** A block's text: its first line and the continuation lines up to the next blank line or bullet. */
function blockText(lines: readonly string[], start: number): string {
  const end = lines.findIndex((line, index) => index > start && (line.trim() === '' || BULLET.test(line)));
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

function itemsOf(root: string, file: string, extract: (lines: readonly string[]) => { line: number; text: string }[]): OpenItem[] {
  const lines = readFileSync(join(root, file), 'utf8').split('\n');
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
