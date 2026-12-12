/** Every application table. The seed and the test helper empty exactly these; core-schema.test checks none is missing. */
export const ALL_TABLES = [
  'users',
  'products',
  'orders',
  'order_items',
  'order_status_history',
  'outbox_events',
  'refresh_tokens',
] as const;

/** Empties every table and restarts their id sequences. A constant built from constants: nothing user-supplied. */
export const TRUNCATE_ALL_TABLES_SQL = `TRUNCATE ${ALL_TABLES.join(', ')} RESTART IDENTITY CASCADE`;
