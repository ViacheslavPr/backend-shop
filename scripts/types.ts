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

