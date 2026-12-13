import { defineConfig } from 'vitest/config';
import { databaseTestOptions } from '../../vitest.shared.mts';

// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/testing/openapi-violations/index.ts'],
    ...databaseTestOptions,
  },
});
