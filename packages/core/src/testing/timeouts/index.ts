import {
  DATABASE_STATEMENT_TIMEOUT_MS,
  DATABASE_TRANSACTION_TIMEOUT_MS,
} from '../../platform/db/create-prisma-client/index.ts';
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

/**
 * Lifetime of the longest test gate: the worker's outbox lock, held while a worker process is spawned and while its
 * loop runs into the lock. Every other gate (TEST_TX_TIMEOUT_MS) is shorter.
 */
export const TEST_LOCK_HOLD_LIMIT_MS = 60_000;

/**
 * idle_in_transaction_session_timeout of testPrisma, which runs every gate: a gate idles inside its transaction while
 * contenders start, so PostgreSQL must not end it before the longest hold does. TEST_WAIT_MS past it, so Prisma's own
 * transaction timeout always ends an overlong gate first.
 */
export const TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS = TEST_LOCK_HOLD_LIMIT_MS + TEST_WAIT_MS;

/** Bound on an operation that must finish quickly (not blocked, or failing fast): it takes milliseconds when it does. */
export const TEST_RACE_MS = 5_000;

/**
 * Rate-limit window of the tests that wait one out: long enough that requests sent back to back fall in one window,
 * short enough to wait for its end.
 */
export const TEST_RATE_LIMIT_WINDOW_MS = 800;

/** Interval of every test poll loop that queries in-process state or the database. */
export const TEST_POLL_MS = 20;

/** Slack when a test compares a DB timestamp with the host clock: host vs DB `clock_timestamp()` skew plus a round trip. */
export const CLOCK_SLACK_MS = 1_000;

/** How far past its own timeout an operation may finish before a test calls it hung: timer and event-loop lag. */
export const TIMEOUT_SLACK_MS = 500;

/** The request timeout of a listening test app: far above a local request, small enough to wait out in a test. */
export const TEST_HTTP_REQUEST_TIMEOUT_MS = 300;

/** A statement_timeout for a test app: met at once behind a held lock, far above any plain test query. */
export const TEST_STATEMENT_TIMEOUT_MS = 200;

/**
 * The statement timeout of a ratio test: a production statement/transaction pair scaled down to it, so the test sees
 * which of the two fires first. Not TEST_STATEMENT_TIMEOUT_MS: the margin it leaves to the transaction timeout must
 * also hold the statements that run before the blocked one, and at 200 ms (a 50 ms margin) a loaded machine ate it
 * about once in 17 runs. 1 s leaves 250 ms at the APIs' ratio.
 */
export const TEST_SCALED_STATEMENT_TIMEOUT_MS = 1_000;

/** The APIs' interactive-transaction timeout scaled down with TEST_SCALED_STATEMENT_TIMEOUT_MS at the production ratio. */
export const TEST_SCALED_TRANSACTION_TIMEOUT_MS =
  (TEST_SCALED_STATEMENT_TIMEOUT_MS * DATABASE_TRANSACTION_TIMEOUT_MS) / DATABASE_STATEMENT_TIMEOUT_MS;

/**
 * How long a ratio test holds its lock: past TEST_SCALED_TRANSACTION_TIMEOUT_MS by as much as the statement timeout is
 * below it. Prisma does not abort a query in flight when its transaction expires, so only a lock released after the
 * expiry tells the two orders apart: statement timeout first → 57014 (503); transaction first → P2028 (500).
 */
export const TEST_LOCK_HELD_PAST_TRANSACTION_MS =
  2 * TEST_SCALED_TRANSACTION_TIMEOUT_MS - TEST_SCALED_STATEMENT_TIMEOUT_MS;
