import { defineConfig } from 'vitest/config';

// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: './test/global-setup.ts',
    // All test files share one Redis database (index 15) and flush it in beforeEach.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
