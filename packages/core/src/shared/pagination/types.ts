/** One keyset page; `nextCursor` is null on the last page. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/** Keyset position of an order: created_at in UTC with microseconds (as PostgreSQL stores it) and the order id. */
export interface CursorPosition {
  readonly createdAt: string;
  readonly id: number;
}

export interface PageDto<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
}
