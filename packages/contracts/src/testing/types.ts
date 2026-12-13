/** The reason a schema rejected an input: Zod issue code + path to the offending value. */
export interface IssueSummary {
  readonly code: string;
  readonly path: readonly PropertyKey[];
}
