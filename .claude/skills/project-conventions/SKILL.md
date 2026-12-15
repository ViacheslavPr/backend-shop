---
name: project-conventions
description: Orders Lab monorepo conventions — packages and apps, where files belong, latest stable versions policy, Prisma 7 setup, DB naming, money, git. Use for any work in this repository.
---

# Orders Lab project conventions

## Layout

- pnpm monorepo, namespace `@orders/*` (folder rules: `code-structure`):
  - `apps/*`: `public-api`, `private-api`, `worker` — the three deployables;
  - `packages/contracts` — Zod schemas shared with the frontend;
  - `packages/core` — modules (services, repositories, entities), platform, shared, Prisma.
- **Everything that belongs to one app/package lives inside it**: Dockerfile, `.env.example`, README, docs, specs/plans. Tests sit in the unit folder of the code they test (`code-structure`).
- Root holds only monorepo-wide files: `compose.yaml`, `pnpm-workspace.yaml`, `package.json`, `.nvmrc`, `.gitignore`, `tsconfig.base.json`, `vitest.shared.mts` (Vitest options every package and app shares), `README.md`, `.dockerignore` (every image builds from the root), `.env.docker.example` (fake compose secrets, copied to the gitignored root `.env`), `.github/` (the whole CI: one workflow `workflows/ci.yml`, shared composite actions `actions/setup`, `actions/image`, `actions/affected`; `dependabot.yml`), `.claude/`, `.dependency-cruiser.cjs` (import rules for `pnpm lint:deps`), `.oxlintrc.json` and `.oxfmtrc.json` (the one lint and the one format config: `pnpm lint`, `pnpm format`, `pnpm format:check`), `.editorconfig` (editor defaults matching `.oxfmtrc.json`), `scripts/` (repository-wide Node scripts in unit folders (`lint-deps`); own `tsconfig.json` and `vitest.config.ts`: `pnpm tsc:scripts`, `pnpm test:scripts`), `load-test/` (hand-run k6 load regression on its own compose project `orders-load`, database `orders_load`; not in CI, not linted: `load-test/README.md`).
- Dockerfiles: `apps/<app>/Dockerfile` per app, `docker/migrate/Dockerfile` for the migration image (a job, not a service), `docker/postgres/initdb/` for the local Postgres init scripts; build context is the repo root. A new app gets its Dockerfile, a service in `compose.yaml` (profile `apps`), nothing in CI: `ci.yml`'s `service (<app>)` job finds every folder of `apps/` with a `package.json` and runs it when `.github/actions/affected` says the change affects it (a repository-wide file, or `pnpm --filter "...[<base>]" ls` lists the app).
- The orders DB is shared by all apps → schema, migrations, seed live in `packages/core/prisma/`.
- The layout (one `packages/core`, services split from repositories, one folder per unit) is described in `code-structure`.

## Versions

- Latest **stable** versions only (no RC/beta). Check `npm view <pkg> version` before adding a dependency.
- Versions are exact. A dependency used by more than one `package.json` takes its version from the `catalog:` of `pnpm-workspace.yaml` and is written `"catalog:"` in each manifest; change it there, once.
- If a combination is incompatible — **stop and report to the user**. Never silently downgrade.
- Before using any library API, check its current docs (Context7).

## Stack

Node 26 (nvm, `.nvmrc`), TypeScript 7, pnpm 12, PostgreSQL 19 (Docker), Prisma 7, Vitest, Fastify, Zod, Redis/ioredis, Pino; oxlint + oxlint-tsgolint (lint, type-aware), oxfmt (format).

## Prisma 7

- `prisma.config.ts` (`defineConfig` from `prisma/config`), datasource URL from env there.
- Generator `provider = "prisma-client"` with explicit `output`; generated code is gitignored.
- Client only via `createPrismaClient` (`platform/db/create-prisma-client`): a `PrismaClient` over `PrismaPg` with a connect timeout, a server-side `statement_timeout` on every connection and an interactive-transaction timeout, the statement timeout always below the transaction timeout. Every app passes `slowQueries: { log, thresholdMs: config.slowQueryMs }`: a statement slower than `SLOW_QUERY_MS` is logged at warn as `slow query` (SQL text only).
- CHECK constraints are added by hand to the SQL migration (`migrate dev --create-only`, edit, apply).
- In production `src/`, only `repositories/` and `platform/db/` touch the Prisma client; `prisma/seed.ts`, the `testing/` helpers and tests also use it. A service opens `prisma.$transaction` and passes `tx` to every repository call that must be atomic (e.g. an order write and its outbox event).

## Logging

- pino, one JSON object per line on stdout (`createLogger`, `platform/logger/create-logger`).
- The message is a static string; the data goes in the object: `log.warn({ orderId, durationMs }, 'slow thing')`, never `${...}` in the message.
- `requestId` and `eventId` come from the ambient log context (`runWithLogContext`, `platform/logger/log-context`), which the logger's mixin adds to every line. The HTTP request hook and the worker's per-event processing open it; `requestId` is never passed by hand or added to a log call. The worker's event lines also name `eventId` explicitly; pino merges it with the context's field, so it appears once.
- A long service operation runs inside `timedOperation(deps.logger, { operation: '<area>.<verb>', ...ids }, run)` (`platform/logger/timed-operation`): `operation started` and `operation finished` with `outcome` and `durationMs`, at debug.
- Never log SQL parameters, tokens, passwords or PII (emails, names). Slow-query and slow-command lines carry the SQL text and the command name only. Slow-command and rate-limit lines never carry Redis keys or arguments (a rate-limit key holds the client IP). The catalog's cache warnings name the catalog key (`orders:v1:products:<id|list>`), which holds no PII.

## Database

- Tables/columns `snake_case` (tables plural) via `@map`/`@@map`; camelCase in TS.
- Time: `timestamptz`. Money: integer minor units (kopecks), `_minor`/`Minor` suffix. In TS a single amount is `number`; aggregated sums are computed in SQL with a `bigint` cast and returned as `bigint` (can exceed int4).
- Order status: `orders.status` + `order_status_history`, changed together in one transaction.

## Local environment

- Postgres from root `compose.yaml` on host port **5433**; databases `orders` (dev) and `orders_test` (tests, created by `docker/postgres/initdb/01-create-test-db.sql`, which `compose.yaml` mounts as the Postgres init script).
- `.env` next to `prisma.config.ts` (from `.env.example`): `DATABASE_URL`, `TEST_DATABASE_URL`, `REDIS_URL`, `TEST_REDIS_URL` (Redis DB 15). Tests use only `TEST_DATABASE_URL` and `TEST_REDIS_URL`, never the dev DB.
- Redis from `compose.yaml` on host port **6380**; tests use only DB 15.

## Lint and format

- Before handing off any change, `pnpm lint` (oxlint, type-aware, fails on any warning) and `pnpm format:check` (oxfmt) are clean; `pnpm format` rewrites what the check refuses. CI runs both in the `repo` job.
- A lint finding is fixed in the code. A disable comment is rare, one rule at a time, with its reason: `// oxlint-disable-next-line <rule> -- <reason>`. Never turn a rule off in `.oxlintrc.json` to make a change pass.

## Git

- Do not commit unless the user explicitly asks.
