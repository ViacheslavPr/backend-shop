import { defineConfig } from 'vitest/config';

// Vitest requires the config to be the module's default export.
// No globalSetup: http-kit tests never touch the database.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
