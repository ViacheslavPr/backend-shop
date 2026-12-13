import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from '../vitest.shared.mts';

// Tests of the root scripts (`pnpm test:scripts`): no database, so only the shared timeouts.
// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/fixtures/**', '**/node_modules/**'],
    ...sharedTestOptions,
  },
});
