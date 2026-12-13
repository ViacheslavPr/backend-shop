/** The reason a schema rejected an input: Zod issue code + path to the offending value. */
export interface IssueSummary {
  readonly code: string;
  readonly path: readonly PropertyKey[];
}

/** One line of an order request as a test builds it. */
export interface OrderLine {
  readonly productId: number;
  readonly quantity: number;
}
