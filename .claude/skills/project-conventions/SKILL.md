---
name: project-conventions
description: Orders Lab monorepo conventions — packages and apps, where files belong, latest stable versions policy, Prisma 7 setup, DB naming, money, git. Use for any work in this repository.
---

# Orders Lab project conventions

## Layout
- pnpm monorepo, namespace `@orders/*`:
  - `apps/*`: `public-api`, `private-api`, `worker` — the three deployables;
  - `packages/contracts` — Zod schemas shared with the frontend;
  - `packages/core` — modules (services, repositories, entities), platform, shared, Prisma.
  Folder rules: `code-structure`.
- **Everything that belongs to one app/package lives inside it**: Dockerfile, its CI (`.github/ci/action.yml`), `.env.example`, README, docs, specs/plans. Tests sit in the unit folder of the code they test (`code-structure`).
- Root holds only monorepo-wide files: `compose.yaml`, `pnpm-workspace.yaml`, `package.json`, `.nvmrc`, `.gitignore`, `tsconfig.base.json`, `vitest.shared.mts` (Vitest options every package and app shares), `README.md`, `.dockerignore` (every image builds from the root), `.env.docker.example` (fake compose secrets, copied to the gitignored root `.env`), `.github/` (GitHub runs workflows only from `.github/workflows/`: `ci.yml` and one trigger `<app>.yml` per app; shared composite actions `actions/affected`, `actions/setup` and `actions/image`; `dependabot.yml`, which must list every shared action), `.claude/`, `.dependency-cruiser.cjs` (import rules for `pnpm lint:deps`), `scripts/` (repository-wide Node scripts in unit folders: `lint-deps` and `service-ci`; own `tsconfig.json` and `vitest.config.ts`: `pnpm tsc:scripts`, `pnpm test:scripts`).
- Dockerfiles: `apps/<app>/Dockerfile` per app, `docker/migrate/Dockerfile` for the migration image (a job, not a service), `docker/postgres/initdb/` for the local Postgres init scripts; build context is the repo root. A new app gets its Dockerfile, a service in `compose.yaml` (profile `apps`), its CI `apps/<app>/.github/ci/action.yml` and a trigger `.github/workflows/<app>.yml` that calls it (`scripts/service-ci` fails without them). A trigger has no path list: its `affected` job (`.github/actions/affected`) runs the CI when a repository-wide file changed (the list lives only in that action) or when `pnpm --filter "...[<base>]" ls` lists the app, i.e. it or a workspace package it depends on changed since the PR base or the previous push.
- The orders DB is shared by all apps → schema, migrations, seed live in `packages/core/prisma/`.
- The layout (one `packages/core`, services split from repositories, one folder per unit) is described in `code-structure`.

## Versions
- Latest **stable** versions only (no RC/beta). Check `npm view <pkg> version` before adding a dependency.
- Versions are exact. A dependency used by more than one `package.json` takes its version from the `catalog:` of `pnpm-workspace.yaml` and is written `"catalog:"` in each manifest; change it there, once.
- If a combination is incompatible — **stop and report to the user**. Never silently downgrade.
- Before using any library API, check its current docs (Context7).

## Stack
Node 26 (nvm, `.nvmrc`), TypeScript 7, pnpm 12, PostgreSQL 19 (Docker), Prisma 7, Vitest, Fastify, Zod, Redis/ioredis, Pino.

## Prisma 7
- `prisma.config.ts` (`defineConfig` from `prisma/config`), datasource URL from env there.
- Generator `provider = "prisma-client"` with explicit `output`; generated code is gitignored.
- Client only via `createPrismaClient` (`platform/db/create-prisma-client`): a `PrismaClient` over `PrismaPg` with a connect timeout, a server-side `statement_timeout` on every connection and an interactive-transaction timeout, the statement timeout always below the transaction timeout.
- CHECK constraints are added by hand to the SQL migration (`migrate dev --create-only`, edit, apply).
- In production `src/`, only `repositories/` and `platform/db/` touch the Prisma client; `prisma/seed.ts`, the `testing/` helpers and tests also use it. A service opens `prisma.$transaction` and passes `tx` to every repository call that must be atomic (e.g. an order write and its outbox event).

## Database
- Tables/columns `snake_case` (tables plural) via `@map`/`@@map`; camelCase in TS.
- Time: `timestamptz`. Money: integer minor units (kopecks), `_minor`/`Minor` suffix. In TS a single amount is `number`; aggregated sums are computed in SQL with a `bigint` cast and returned as `bigint` (can exceed int4).
- Order status: `orders.status` + `order_status_history`, changed together in one transaction.

## Local environment
- Postgres from root `compose.yaml` on host port **5433**; databases `orders` (dev) and `orders_test` (tests, created by `docker/postgres/initdb/01-create-test-db.sql`, which `compose.yaml` mounts as the Postgres init script).
- `.env` next to `prisma.config.ts` (from `.env.example`): `DATABASE_URL`, `TEST_DATABASE_URL`, `REDIS_URL`, `TEST_REDIS_URL` (Redis DB 15). Tests use only `TEST_DATABASE_URL` and `TEST_REDIS_URL`, never the dev DB.
- Redis from `compose.yaml` on host port **6380**; tests use only DB 15.

## Git
- Do not commit unless the user explicitly asks.
