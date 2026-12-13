// The one source of how long tests wait and how often they poll. A value that must differ gets its own name here,
// with the reason it differs.

/** How long a test waits for something it expects in-process: lock waiters, a free transaction slot, a loop tick. */
export const TEST_WAIT_MS = 10_000;

/** A spawned service first compiles and connects to PostgreSQL and Redis, so waiting on it takes longer. */
export const TEST_PROCESS_WAIT_MS = 15_000;

/** A CLI run (prisma, node) also loads its whole toolchain; past this a process that never exits reports `status: null`. */
export const TEST_CLI_TIMEOUT_MS = 20_000;

/** Lifetime of a test transaction that holds a gate: twice TEST_WAIT_MS, so the waiters' deadline always fires first. */
export const TEST_TX_TIMEOUT_MS = 20_000;

/** Bound on an operation that must finish quickly (not blocked, or failing fast): it takes milliseconds when it does. */
export const TEST_RACE_MS = 5_000;

/** Interval of every test poll loop that queries in-process state or the database. */
export const TEST_POLL_MS = 20;

/** Slack when a test compares a DB timestamp with the host clock: host vs DB `clock_timestamp()` skew plus a round trip. */
export const CLOCK_SLACK_MS = 1_000;

/** How far past its own timeout an operation may finish before a test calls it hung: timer and event-loop lag. */
export const TIMEOUT_SLACK_MS = 500;

/** A statement_timeout for a test app: met at once behind a held lock, far above any plain test query. */
export const TEST_STATEMENT_TIMEOUT_MS = 200;
