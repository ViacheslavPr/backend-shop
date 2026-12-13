/** One open item found in a planning document: where it is and its text. */
export interface OpenItem {
  /** Path relative to the scanned root, with `/` separators. */
  readonly file: string;
  /** 1-based line number. */
  readonly line: number;
  readonly text: string;
}

/** A 1-based line number and the text found there. */
export interface LineText {
  readonly line: number;
  readonly text: string;
}

/** A Markdown heading: its level (number of `#`) and title. */
export interface Heading {
  readonly level: number;
  readonly title: string;
}

/** A body row of a Markdown table: its 1-based line and trimmed cells. */
export interface TableRow {
  readonly line: number;
  readonly cells: readonly string[];
}

/** A Markdown table: the cells of its header row and its body rows. */
export interface MarkdownTable {
  readonly header: readonly string[];
  readonly rows: TableRow[];
}

/** What `pnpm lint:deps` found: rule violations (and their report text) and TypeScript files it could not read. */
export interface LintDepsReport {
  readonly violations: number;
  /** Each violation as `<rule>: <from> → <to>`, sorted. */
  readonly found: readonly string[];
  readonly text: string;
  readonly missed: readonly string[];
}

/** The exit status (null when killed by a signal) and stdout of a script run by a test. */
export interface ScriptRun {
  readonly status: number | null;
  readonly stdout: string;
}
