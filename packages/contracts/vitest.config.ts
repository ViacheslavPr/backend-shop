import { defineConfig } from 'vitest/config';

// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: './test/global-setup.ts',
    // Seam tests share one database (orders_test) with other packages' test runs.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
