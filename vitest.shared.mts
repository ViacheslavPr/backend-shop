import { fileURLToPath } from 'node:url';

// Options every package's vitest.config.ts shares. A plain module (not `@orders/core/testing`): that entry loads
// .env and Prisma, which a config file must not. `.mts` keeps it ESM: the root package.json has no "type".

/** Per test: above every wait in `@orders/core/testing` timeouts, so a helper's own message wins over Vitest's. */
const TEST_TIMEOUT_MS = 30_000;
/** Per hook: global setup applies migrations and starts clients, slower than one test. */
const HOOK_TIMEOUT_MS = 60_000;

export const sharedTestOptions = { testTimeout: TEST_TIMEOUT_MS, hookTimeout: HOOK_TIMEOUT_MS } as const;

/**
 * Options of every package that tests against orders_test and Redis DB 15: core's global setup (test-DB and
 * test-Redis guards, `prisma generate`, migrations) runs once, and test files run one at a time because they share
 * one database.
 */
export const databaseTestOptions = {
  globalSetup: fileURLToPath(new URL('./packages/core/src/testing/global-setup.ts', import.meta.url)),
  fileParallelism: false,
  ...sharedTestOptions,
} as const;
