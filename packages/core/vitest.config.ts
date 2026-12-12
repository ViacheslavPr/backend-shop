import { defineConfig } from 'vitest/config';
import { databaseTestOptions } from '../../vitest.shared.mts';

// Vitest requires the config to be the module's default export.
export default defineConfig({
  test: {
    // Tests sit next to the code they test; the Prisma schema tests sit next to schema.prisma.
    include: ['src/**/*.test.ts', 'prisma/**/*.test.ts'],
    ...databaseTestOptions,
  },
});
