# @orders/core

Everything the three apps share: business modules, the Prisma schema, Redis cache, HTTP plumbing, process lifecycle and test infrastructure. Layout rules: `.claude/skills/code-structure`. Restructure plan and decisions: `docs/2026-12-12-core-restructure-plan.md`.

## Entry points

| Import                         | For                                                                                                                                                                                                                                                            | Loads Fastify |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `@orders/core`                 | all apps: services, errors, Prisma client (slow-query logging), cache (slow-command logging), logger with the request-id log context                                                                                                                           | no            |
| `@orders/core/http`            | public-api, private-api: `createHttpApp` (request ids, problem+json errors incl. 503 for an unavailable database, per-IP rate limits in Redis with 429 `RATE_LIMITED`, `/health`, `/ready`), env schemas, request parsing, DTO mappers, `buildOpenApiDocument` | yes           |
| `@orders/core/process`         | worker: env parsing, exit codes, graceful shutdown                                                                                                                                                                                                             | no            |
| `@orders/core/testing`         | tests: test DB (`orders_test`), test Redis (DB 15), HTTP test helpers, `seed` (empties every table, then writes the dev data; needs vitest)                                                                                                                    | no            |
| `@orders/core/testing/prepare` | vitest global setups: guard + `prisma generate` + `migrate deploy`, Redis guard                                                                                                                                                                                | no            |

## Layout

```
prisma/        schema.prisma, migrations/, seed.ts (+ schema tests)
src/modules/   catalog, auth, orders, outbox — services/, repositories/, entities/, mappers/, cache/
src/platform/  db (+ slow-query), cache (+ slow-commands), logger/{create-logger,log-context,timed-operation,duration},
               http/{app,errors,request,openapi}, process/{env,lifecycle}
src/shared/    errors, pagination, time, single-flight, succeeds-within, read-field
src/seams/     tests of the joints between modules
src/testing/   db/, redis/, http/, env/, openapi/, service-deps/, global-setup.ts
```

Every unit is a folder: `services/order/index.ts` + `index.test.ts`, extra test files in `services/order/tests/`. Rules: `.claude/skills/code-structure`.

## Commands (from this directory)

```sh
cp .env.example .env          # local defaults for compose.yaml
pnpm db:generate              # Prisma client into generated/
pnpm db:migrate               # dev DB migrations
pnpm db:seed                  # seed the dev DB
./node_modules/.bin/tsc --noEmit -p .
./node_modules/.bin/vitest run          # needs `pnpm db:up` at the repo root
```
