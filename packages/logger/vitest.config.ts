import { defineConfig } from 'vitest/config';

// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
