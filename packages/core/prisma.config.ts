import { existsSync } from 'node:fs';
import { defineConfig, env } from 'prisma/config';

// Fills only variables that are not set yet; a missing .env is fine (CI sets them directly).
if (existsSync('.env')) {
  process.loadEnvFile();
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
