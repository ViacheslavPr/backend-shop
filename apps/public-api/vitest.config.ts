import { defineConfig } from 'vitest/config';

// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    globalSetup: './src/testing/global-setup.ts',
    // All test files share one database (orders_test) and truncate it in beforeEach.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
