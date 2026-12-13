/** What `pnpm lint:deps` found: rule violations (and their report text) and TypeScript files it could not read. */
export interface LintDepsReport {
  readonly violations: number;
  readonly text: string;
  readonly missed: readonly string[];
}
