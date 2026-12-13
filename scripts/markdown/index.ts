import type { Heading, LineText, MarkdownTable } from '../types.ts';

// Markdown reading for the repository scripts: headings, tables, sections and their blocks, fenced code. Line numbers
// are 1-based wherever a result carries one.

const FENCE = /^\s*(```|~~~)/;
const BACKTICK_RUN = /^`+/;
const ESCAPED_PIPE = '\\|';
const BULLET = /^[-*] /;
const HEADING = /^(#{1,6})\s+(.*)$/;
const TABLE_SEPARATOR = /^\|[\s:|-]+\|$/;

export function headingOf(line: string): Heading | undefined {
  const match = HEADING.exec(line);
  return match === null ? undefined : { level: match[1]?.length ?? 0, title: (match[2] ?? '').trim() };
}

/**
 * The trimmed cells of a table row, outer pipes dropped. A pipe inside a code span (any number of backticks) or escaped
 * as `\|` belongs to its cell; the escape is removed.
 */
export function cellsOf(row: string): string[] {
  const text = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const cells: string[] = [''];
  let codeRun = 0;
  for (let index = 0; index < text.length; index += 1) {
    const run = BACKTICK_RUN.exec(text.slice(index))?.[0] ?? '';
    if (run !== '') {
      codeRun = codeRun === 0 ? run.length : codeRun === run.length ? 0 : codeRun;
      cells[cells.length - 1] += run;
      index += run.length - 1;
    } else if (text.startsWith(ESCAPED_PIPE, index)) {
      cells[cells.length - 1] += '|';
      index += 1;
    } else if (text[index] === '|' && codeRun === 0) {
      cells.push('');
    } else {
      cells[cells.length - 1] += text[index] ?? '';
    }
  }
  return cells.map((cell) => cell.trim());
}

/** The tables of a file: each one's header cells and its body rows (1-based line, cells), separator excluded. */
export function tablesOf(lines: readonly string[]): MarkdownTable[] {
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

/** Line indexes of the body of every section whose title matches, up to the next heading of the same or a higher level. */
export function sectionBodies(lines: readonly string[], title: RegExp): number[][] {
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
export function blockStarts(lines: readonly string[], body: readonly number[]): LineText[] {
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

/** The lines with every fenced code block (fences included) blanked, so line numbers stay put. */
export function withoutFencedCode(lines: readonly string[]): string[] {
  // The marker of the open fence: a fence closes only on the same marker (``` inside ~~~ is content, and back).
  let openMarker: string | undefined;
  return lines.map((line) => {
    const marker = FENCE.exec(line)?.[1];
    const blank = openMarker !== undefined || marker !== undefined;
    if (marker !== undefined && (openMarker === undefined || openMarker === marker)) {
      openMarker = openMarker === undefined ? marker : undefined;
    }
    return blank ? '' : line;
  });
}
