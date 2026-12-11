---
name: project-conventions
description: Orders Lab monorepo conventions — file placement per service/package, latest stable versions policy, Prisma 7 setup, DB naming, money, git. Use for any work in this repository.
---

# Orders Lab project conventions

## Layout
- pnpm monorepo: `apps/*` (public-api, private-api, worker), `packages/*` (contracts, business-logic, database, cache, logger). Package namespace `@orders/*`.
- **Everything that belongs to one service/package lives inside it**: Dockerfile, `.env.example`, tests, README, docs, specs/plans, migrations.
- Root holds only monorepo-wide files: `compose.yaml`, `pnpm-workspace.yaml`, `package.json`, `.nvmrc`, `.gitignore`, `tsconfig.base.json`, `.claude/`.
- The orders DB is shared by all apps → schema, migrations, seed live in `packages/database`.

## Versions
- Latest **stable** versions only (no RC/beta). Check `npm view <pkg> version` before adding a dependency.
- If a combination is incompatible — **stop and report to the user**. Never silently downgrade.
- Before using any library API, check its current docs (Context7).

## Stack
Node 26 (nvm, `.nvmrc`), TypeScript 7, pnpm 12, PostgreSQL 19 (Docker), Prisma 7, Vitest, later Fastify, Zod, Redis/ioredis, Pino.

## Prisma 7
- `prisma.config.ts` (`defineConfig` from `prisma/config`), datasource URL from env there.
- Generator `provider = "prisma-client"` with explicit `output`; generated code is gitignored.
- Client only via `new PrismaClient({ adapter: new PrismaPg({ connectionString }) })`.
- CHECK constraints are added by hand to the SQL migration (`migrate dev --create-only`, edit, apply).

## Database
- Tables/columns `snake_case` (tables plural) via `@map`/`@@map`; camelCase in TS.
- Time: `timestamptz`. Money: integer minor units (kopecks), `_minor`/`Minor` suffix. In TS a single amount is `number`; aggregated sums are computed in SQL with a `bigint` cast and returned as `bigint` (can exceed int4).
- Order status: `orders.status` + `order_status_history`, changed together in one transaction.

## Local environment
- Postgres from root `compose.yaml` on host port **5433**; databases `orders` (dev) and `orders_test` (tests, created by `packages/database/docker/initdb`).
- `packages/database/.env` (from `.env.example`): `DATABASE_URL`, `TEST_DATABASE_URL`. Tests use only `TEST_DATABASE_URL`, never the dev DB.

## Git
- Do not commit unless the user explicitly asks.
