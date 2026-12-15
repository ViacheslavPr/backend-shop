# orders-lab

A shop backend in a pnpm monorepo. `public-api` is the HTTP API for shop users: register, log in,
refresh tokens, browse products, place and read their own orders. `private-api` is the back-office
API for staff: write products, read all orders, change order status. `worker` processes the
transactional outbox: it delivers order notifications (log lines for now) and invalidates the
product cache. All three share one PostgreSQL database; Redis holds the product cache and the
APIs' rate-limit counters, and neither is required.

## Architecture

```
  shop users (Bearer JWT)          back office (x-api-key)
          |                                |
          v                                v
  +-------------------+          +-------------------+          +-------------------+
  | apps/public-api   |          | apps/private-api  |          | apps/worker       |
  | :3000             |          | :3001             |          | outbox loop       |
  +---------+---------+          +---------+---------+          +----+---------+----+
            |   wiring only: config, routes, auth   |                 |         |
            +--------------------+------------------+-----------------+         |
                                 v                                              |
                       +-------------------+                                    |
                       | @orders/core      | business rules, Prisma, cache,     |
                       | packages/core     | HTTP and process plumbing          |
                       +---------+---------+                                    |
                                 v                                              |
                       +-------------------+                                    |
                       | @orders/contracts | Zod schemas only                   |
                       +-------------------+                                    |
                                                                                |
  PostgreSQL: users, refresh_tokens, products, orders, order_items,             |
              order_status_history, outbox_events  <---- polled by the worker --+
  Redis:      product cache (read-through in public-api, invalidated by private-api
              and by the worker on product.created and product.price_changed)
              and the APIs' per-IP rate-limit counters
```

Every business write that produces an event appends a row to `outbox_events` in the same
transaction. The worker claims batches with `FOR UPDATE SKIP LOCKED` (several workers may run) and
delivers at least once.

| Path                                       | What it is                                                                                                                       | Docs                                                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `packages/contracts` (`@orders/contracts`) | Zod 4 schemas and inferred types for HTTP and events; depends only on `zod`                                                      | [README](packages/contracts/README.md)                                                            |
| `packages/core` (`@orders/core`)           | modules (catalog, auth, orders, outbox), platform, shared, Prisma schema, migrations, seed, test helpers                         | [README](packages/core/README.md), [system walkthrough](packages/core/docs/system-walkthrough.md) |
| `apps/public-api`                          | customer API: `/auth/*`, `/products*`, `/orders*`                                                                                | [README](apps/public-api/README.md), [how it works](apps/public-api/docs/how-it-works.md)         |
| `apps/private-api`                         | staff API behind `x-api-key`: products, all orders, status changes                                                               | [README](apps/private-api/README.md), [how it works](apps/private-api/docs/how-it-works.md)       |
| `apps/worker`                              | outbox worker: `order.created`, `order.status_changed`, `product.price_changed`, `product.created`; deletes old processed events | [README](apps/worker/README.md), [how it works](apps/worker/docs/how-it-works.md)                 |

## Requirements

- Node 26 (`.nvmrc`; `engines.node` is `>=26`). Apps run `.ts` files directly with `node`.
- pnpm 12.29.0 (`packageManager` in `package.json`).
- Docker with Compose, for PostgreSQL 19 and Redis 8.12 from `compose.yaml`.

## Quick start

```sh
pnpm install
pnpm db:up            # docker compose up -d --wait
```

`compose.yaml` exposes Postgres on host port **5433** (user/password/db `orders`) and Redis on host
port **6380** (no persistence). On the first start of the volume an init script creates the test
database `orders_test` next to the dev database `orders`.

Copy the env examples (local defaults that match `compose.yaml`):

```sh
cp packages/core/.env.example     packages/core/.env       # Prisma CLI, seed and tests
cp apps/public-api/.env.example   apps/public-api/.env
cp apps/private-api/.env.example  apps/private-api/.env
cp apps/worker/.env.example       apps/worker/.env
```

Generate the Prisma client, apply migrations and seed. These target the **dev** database
(`DATABASE_URL` in `packages/core/.env`); `db:seed` clears all tables before inserting demo data.

```sh
pnpm db:generate      # prisma generate (client into packages/core/generated/)
pnpm db:deploy        # prisma migrate deploy on the dev DB
pnpm db:seed          # demo users, products and orders
```

Other root scripts: `pnpm db:migrate` (`prisma migrate dev`), `pnpm db:reset` (`prisma migrate
reset --force`, wipes the dev DB), `pnpm db:down` (`docker compose down`).

Run the apps, one terminal each (`dev` adds `--watch`, `start` does not; both load `.env` if present):

```sh
pnpm --filter @orders/public-api dev     # http://localhost:3000
pnpm --filter @orders/private-api dev    # http://localhost:3001
pnpm --filter @orders/worker dev         # no HTTP port
```

Health check: `GET /health` on both APIs answers `200 {"status":"ok"}` without auth and touches neither Postgres nor
Redis. Readiness: `GET /ready` on both APIs (no auth, outside the private-api key check) pings Postgres and Redis;
concurrent probes share one check, and each ping has its own timeout (the Postgres one also server-side, as a
`statement_timeout`). Every other query is bounded server-side too: connections start with `statement_timeout` 4 s in
the APIs (transactions 5 s) and 25 s in the worker (batch transaction 30 s), always below the transaction timeout, and a
statement canceled by it answers 503. A session left idle inside a transaction is ended by PostgreSQL 5 s past the
client's transaction timeout (`idle_in_transaction_session_timeout`: 10 s in the APIs, 35 s in the worker). With the
production clients no transaction outlives its timeout, so this only ends sessions the client gave up; a
`$transaction(fn, { timeout })` longer than the client's would need a longer idle timeout too (the test client sets one
for its lock gates). Every connection has TCP keepalive on, with the first probe after 10 s of silence
(`DATABASE_KEEPALIVE_INITIAL_DELAY_MS`; the OS default is about 2 h on Linux). The HTTP server itself gives a client
30 s (`HTTP_REQUEST_TIMEOUT_MS`) to send a whole request and answers `408` and closes the connection after that; an idle
keep-alive connection is not affected. `/ready` answers `200` with
`{"status":"ready","checks":{"database":"up","cache":"up"|"down"}}` while Postgres is up, since the catalog falls back
to Postgres when the cache is down, and `503` with `"status":"not_ready"` and `"database":"down"` when Postgres is down.
Meanwhile every database-backed route answers `503` `SERVICE_UNAVAILABLE` (problem+json, `Retry-After: 1`) instead of
`500`.

Both APIs limit requests per client IP, counted in Redis so replicas share one count: public-api 100 a minute for every
other route, 10 for login and register together, 30 for refresh and logout; private-api 300. `/health` and `/ready` are
exempt everywhere, and so are public-api's docs routes (private-api's `/openapi.json` is behind the key and counted).
Over the limit: `429 RATE_LIMITED` with `Retry-After` and `X-RateLimit-*`. The client IP is the TCP peer unless
`TRUST_PROXY` lists the load balancers in front. While Redis is down the limits fail open (served, one warning a
minute): no brute-force protection until it is back. A Redis that is down answers at once; one that is connected but
stalled adds its 200 ms command timeout to every request. The counters share Redis with the catalog cache and every
one of them carries a TTL, so any eviction policy, `volatile-*` included, can evict them under memory pressure and reset
a client's limit. Run Redis with `noeviction` (or without `maxmemory`): a full Redis then refuses the count, and the
limits fail open as above.
Details: `apps/public-api/README.md`, Rate limits.

## API documentation (OpenAPI)

Each API describes itself as an OpenAPI 3.1 document built from the same Zod schemas its routes
parse with (`apps/<api>/src/routes/operations`):

|                | public-api (`:3000`)           | private-api (`:3001`)                                   |
| -------------- | ------------------------------ | ------------------------------------------------------- |
| Swagger UI     | `GET /docs`, open              | none (a browser would not send `x-api-key`)             |
| Document       | `GET /openapi.json`, open      | `GET /openapi.json`, needs `x-api-key` (401 without it) |
| Committed copy | `apps/public-api/openapi.json` | `apps/private-api/openapi.json`                         |

- The committed copies make every API change visible in a PR diff. After changing a route, a schema, its `.meta` or the
  app's version (`info.version` comes from its `package.json`), run `pnpm openapi:update` and commit the files; the
  operations test of each app fails while a committed file differs from the generated and served document.
- `/health` and the docs routes themselves are the only routes left out of the document.
- `408 Request Timeout` is not in the document either: Node sends it itself, before Fastify routes the request, with
  no body (no problem+json `ProblemDetails`) and closes the connection, so no operation could describe it honestly
  (see `HTTP_REQUEST_TIMEOUT_MS` above).
- Tests keep the document honest: the coverage test fails for a route without an operation, and in
  every app test an OpenAPI guard checks each response (status, headers, media type, body, problem
  `code`) and, for a 2xx, the request against the document.
- How it is built and why: [the OpenAPI plan](packages/core/docs/2026-12-12-openapi-plan.md).

## Tests

Core and app tests are Vitest against a real PostgreSQL and Redis, so `pnpm db:up` must be running and
`packages/core/.env` must exist. The contracts tests need neither.

```sh
pnpm test                                  # every package and app, one at a time
pnpm --filter @orders/core test            # one package
pnpm --filter @orders/public-api exec tsc --noEmit
pnpm lint:deps                             # import rules (.dependency-cruiser.cjs) over every package and app
pnpm tsc:scripts && pnpm test:scripts      # the root scripts/ (no database)
```

- Tests use only `TEST_DATABASE_URL` (database `orders_test`) and `TEST_REDIS_URL` (Redis DB 15).
  The global setup refuses to run if they point at the dev database or Redis DB.
- The global setup (`packages/core/src/testing/global-setup.ts`) runs `prisma generate` and
  `prisma migrate deploy` on `orders_test`, then checks the test Redis. You never migrate the test
  DB by hand.
- Test files in a package run sequentially (`fileParallelism: false`) and truncate the shared test
  database between tests.

## Lint and format

One root config each: `.oxlintrc.json` (oxlint, with oxlint-tsgolint for the type-aware rules) and `.oxfmtrc.json`
(oxfmt: single quotes, semicolons, trailing commas, 120 columns for code; Markdown prose keeps its own wrapping).

```sh
pnpm lint                                  # oxlint over the whole repository, type-aware; any warning fails
pnpm format                                # oxfmt writes every file it formats
pnpm format:check                          # oxfmt, check only (what CI runs)
```

- The type-aware rules read each package's `tsconfig.json`, and the Prisma client must be generated first
  (`pnpm db:generate`), or every query is typed `any`.
- A finding is fixed in the code. `pnpm format` fixes every format finding; `pnpm exec oxlint --fix` fixes the lint
  findings that have a safe fix. A disable comment (`// oxlint-disable-next-line <rule> -- <reason>`) is the
  exception and always names its reason; `pnpm lint` reports one that no longer suppresses anything.
- `.oxlintrc.json` `overrides`: tests and test helpers (`**/*.test.ts`, `**/testing/**/*.ts`,
  `**/fixtures/**/*.ts`) relax four rules: function length, parameter count, `consistent-function-scoping`, and
  `no-unsafe-assignment` (Vitest's asymmetric matchers are typed `any`). `vitest.config.ts` and `prisma.config.ts` may
  default-export (their tools load the default export); `packages/core/prisma/seed.ts`, `scripts/lint-deps/index.ts`
  and fixtures may use `console`.
- `no-floating-promises` accepts `void`: it is the deliberate escape hatch for a fire-and-forget call that handles its
  own errors (`void app.register(...)`, `void incrementInto(...)`); every other promise is awaited.
- Not linted or formatted: Prisma's `generated/` and `scripts/lint-deps/fixtures/`; oxfmt also leaves the generated
  `apps/*/openapi.json` (written by `pnpm openapi:update`) and `pnpm-lock.yaml` alone. `load-test/` is not linted (k6
  scripts: its `k6/*` imports have no types) but is formatted, except `seed.sql`.

## Docker

Every deployable has its own Dockerfile; the build context is always the repository root:
`apps/public-api/Dockerfile`, `apps/private-api/Dockerfile`, `apps/worker/Dockerfile` and
`docker/migrate/Dockerfile` (the migration image: `prisma migrate deploy`, nothing else). Images run
TypeScript directly on Node 26 (base image `node:26-alpine`: always the latest Node 26, its major must match `.nvmrc`)
as the non-root `node` user, with production dependencies only and no npm. The Prisma CLI is a
devDependency of `@orders/core` and ships only in the migration image.

```sh
docker compose up -d                              # postgres + redis only, as before
cp .env.docker.example .env                       # once: JWT_SECRET, PRIVATE_API_KEY (fake values, replace them)
docker compose --profile apps up -d --build       # + migrate, public-api, private-api, worker
PUBLIC_API_PORT=3100 PRIVATE_API_PORT=3101 docker compose --profile apps up -d --build
docker compose --profile apps stop                # graceful: worker gets 40 s, APIs 15 s
```

- Each app reads its settings from its own `.env.example` (`env_file`); compose replaces
  `DATABASE_URL` and `REDIS_URL` with the compose network addresses.
- `JWT_SECRET` and `PRIVATE_API_KEY` come only from the shell or the root `.env` (gitignored,
  copied from `.env.docker.example`). Without them the APIs refuse to start with
  `must be at least 32 bytes`; the dev values in the apps' `.env.example` are never used here.
- `migrate` runs once against the `orders` database; the apps start after it exits 0 and Redis is
  healthy.
- Every published port (Postgres 5433, Redis 6380, APIs 3000/3001) is bound to `127.0.0.1`. App
  containers run with a read-only root filesystem, all capabilities dropped and
  `no-new-privileges`.

## CI

The whole CI is one workflow, `.github/workflows/ci.yml` (push to `main`, every pull request), with read-only
permissions and every action pinned to a commit SHA (`.github/dependabot.yml` proposes updates weekly). A newer
push cancels a running pull request run. A `main` run is never canceled in progress, but GitHub drops a pending one
when a newer push queues behind it, so every `main` run tests every app.

```
.github/workflows/ci.yml     repo, service (<app>) per app, smoke
.github/actions/setup/       pnpm, Node, install, PostgreSQL and Redis, Prisma client
.github/actions/image/       build one image (no push); only main writes the layer cache
.github/actions/affected/    does this change affect a package? (below)
```

- `repo`: fails when a Dockerfile's Node version does not start with `.nvmrc`; `pnpm lint`; `pnpm format:check`;
  `pnpm lint:deps`; `tsc` and tests of `scripts/`; `tsc` and Vitest for `@orders/contracts` and `@orders/core`; the
  `migrate` image.
- `service (<app>)`: one job per folder of `apps/` with a `package.json`, found at run time, so a new app gets its
  job without editing the workflow. `tsc` and Vitest for that app against `docker compose up postgres redis` (the
  same services and ports as locally, with `packages/core/.env.example` as `.env`), then its image. On a pull
  request, skipped when the change does not affect the app; on a push to `main`, always run.
- `smoke`: starts the whole compose stack with CI-only dummy secrets and checks `/ready` on both APIs, that
  `migrate` exited 0 and that the worker is running.

Affected detection runs only on pull requests and uses pnpm's dependency graph, not path lists. A push to `main` runs
every app: diffing against the commit before the push would skip an app changed only in a dropped pending run.
`.github/actions/affected` diffs against the pull request's base commit (`--no-renames`, so a renamed file lists its old
path too; no base: run). A shared file (listed only there: lockfile, root manifests, toolchain, `compose.yaml`,
`.dockerignore`, `docker/**`, `.github/actions/**`, `ci.yml`) runs every app. Otherwise an app runs when
`pnpm --filter "...[<base>]" ls` lists it, so a core change runs all three and a worker change runs only the worker.
Dependabot reads only the directories it is given, so a new shared action must be added to `.github/dependabot.yml`.

## Project layout and conventions

```
packages/contracts/src/   auth/ catalog/ events/ health/ orders/ shared/   Zod schemas, z.infer types, limits
packages/core/
  prisma/                 schema.prisma, migrations/, seed.ts
  src/modules/<module>/   catalog, auth, orders, outbox:
                          services/ repositories/ entities/ mappers/ cache/
  src/platform/           db, cache, logger, http, process (no business words)
  src/shared/             domain errors, pagination, time units, single-flight, succeeds-within, read-field,
                          sha256-hex
  src/seams/              tests of joints between modules, and the guards: constants, english-only,
                          openapi-schemas, service-readmes
  src/testing/            test DB, test Redis, HTTP and domain test helpers
apps/<api>/src/           server.ts, app.ts, config/, routes/, auth/
apps/worker/src/          main.ts, config/, outbox/, events/, shared/ (timer chain, scheduler, failure text,
                          service name)
load-test/                hand-run k6 load regression on its own compose project (not in CI)
```

- **One folder per unit:** `services/order/index.ts` + `index.test.ts`; extra flows go to
  `services/order/tests/<flow>.test.ts`. No `helpers/`, `utils/`, `common/`.
- **Imports go one way:** apps -> `@orders/core` -> `@orders/contracts`. Contracts import only
  `zod`. Only `repositories/` and `platform/db/` touch Prisma; services own transactions. Of
  platform, a repository imports only `platform/db/`; the one exception is the outbox repository,
  which also reads `platform/logger/log-context` to store the request id with each event.
- **No app depends on another app,** tests included (`apps-import-no-other-app` in
  `.dependency-cruiser.cjs`). Apps meet only through `@orders/core`: private-api and public-api share
  the catalog cache keys and generation, and each tests its own side of that contract
  (`routes/products/tests/cache-contract.test.ts` in each).
- **Apps hold no business rules:** a route parses with Zod, calls a core service, maps to a DTO.
  Errors are `application/problem+json`.
- **New route = new operation:** every route gets an operation in `apps/<api>/src/routes/operations`,
  using the Zod instances its handler parses with; then `pnpm openapi:update`. The coverage test and
  the response guard fail until it is done.
- **One named source per number:** every meaningful constant is declared once (API limits and
  `EVENT_VERSION` live in `@orders/contracts`) and tests import it instead of copying the literal.
  `packages/core/src/seams/constants/index.test.ts` scans `packages/` and `apps/` and fails on a
  duplicate.
- **English only:** code, comments, docs and data are in English. `packages/core/src/seams/english-only/index.test.ts`
  fails on Cyrillic in any tracked file outside its allow-list of deliberate test inputs.
- **Every app has a README** (`packages/core/src/seams/service-readmes/index.test.ts`) documenting exactly the
  env variables its config schema declares (`apps/<app>/src/seams/readme/index.test.ts`).
- Full rules: `.claude/skills/code-structure` and `.claude/skills/project-conventions`.

## Logging

Every service writes one JSON object per line to stdout (pino). Messages are static; the data is in the fields.

- **`requestId` on every line of a request.** The APIs take a valid incoming `x-request-id` or
  generate a UUID, echo it in the response header, and run the request inside an
  `AsyncLocalStorage` log context (`platform/logger/log-context`). The logger's mixin adds
  `requestId` to every line written meanwhile, whichever logger wrote it: `request.log`, the root
  logger a service or cache helper was given, or a slow-operation hook. Fastify's own label is
  renamed from `reqId` to `requestId`, so its `incoming request` and `request completed` lines use
  the same field and carry it exactly once. There is one name for the id everywhere: the header
  `x-request-id`, the log field `requestId`, the column `outbox_events.request_id` and the optional
  `requestId` of `EventEnvelope`.
- **Rate limits.** The request id hook is the first root `onRequest` hook, ahead of the rate limiter and every auth
  hook: the `429 RATE_LIMITED` line and the fail-open warning `rate limit unavailable, serving without a limit` carry
  `requestId` (the warning, logged once a minute, carries the id of the request whose count failed first). The
  limiter's Lua script reaches the slow-command hook as one `eval` per counted request, by command name only: never
  the counter key or the client IP.
- **Across the outbox.** Every outbox event stores the id of the request that wrote it (`request_id`, NULL outside a
  request: seed, scripts). The worker processes each event inside a log context with that `requestId` and the event's
  `eventId`, so `notification: order created`, `notification: order status changed`, `outbox event failed` and `outbox
  event dead` carry the id of the HTTP request that caused them.
- **Start/finish lines (debug).** `operation started` `{ operation, <ids> }` and `operation
  finished` `{ operation, <ids>, outcome: 'success' | 'failure', durationMs }` around order creation
  (`order.create`), order status change (`order.status_change`), refresh-token rotation
  (`refresh_token.rotate`) and product price change (`product.price_change`). The worker logs
  `outbox batch finished` `{ claimed, processed, failed, durationMs }` after every batch that
  claimed events (an empty poll logs nothing). `outbox cleanup finished` (info) has `durationMs`,
  and a graceful stop ends with `shutdown complete` `{ signal, exitCode, durationMs }` (info).
- **Slow operations (warn).** `slow query` `{ durationMs, query }` for a statement that ran longer
  than `SLOW_QUERY_MS` (default 200): the SQL text with `$1` placeholders, never the parameters.
  Outside a transaction the time includes waiting for a free pool connection, so with the pool
  exhausted even `SELECT 1` shows up here. Only a statement that succeeded is reported: a failed or
  canceled one (a statement timeout) shows only as the request's error line, under the same
  `requestId`.
  `slow redis command` `{ command, durationMs }` for a Redis command longer than `SLOW_REDIS_MS`
  (default 50): the command name only, never the key or the arguments. The Redis hook subscribes to
  ioredis's own `diagnostics_channel` tracing channel (`ioredis:command`): a command that failed at
  the 200 ms command timeout is reported too, and the commands of a `multi()` one by one. Both carry
  `requestId`.
- **Shared work logs under the first caller's id.** Work that several requests share runs once,
  inside the request that started it: a `/ready` check joined by concurrent `/ready` calls
  (singleFlight; the slow-query and slow-command lines of its pings), and a throttled warning
  written once a minute (`rate limit unavailable, serving without a limit`). Their lines carry the
  `requestId` of that first request, not of the others.

Tracing one request through both APIs and the worker:

```sh
# every line of one request, in the API and in the worker, from collected logs
jq -c 'select(.requestId == "3f1c...")' public-api.log private-api.log worker.log
# live, from compose
docker compose logs --no-log-prefix public-api worker | jq -cR 'fromjson? | select(.requestId? == "3f1c...")'
# the slow statements of one request
jq -c 'select(.requestId == "3f1c..." and .msg == "slow query") | {durationMs, query}' public-api.log
```

`LOG_LEVEL=debug` adds the start/finish lines. Send your own `x-request-id` (1..128 characters of
`A-Za-z0-9._-`) to find a request by an id you chose; any other value is replaced by a UUID.

## Deploy notes

- **PostgreSQL `lc_messages` must be `C` or `en_*`.** A statement timeout and a cancel request
  (`pg_cancel_backend`) share SQLSTATE 57014 and differ only in their text, which follows
  `lc_messages`. The APIs take every 57014 for a timeout (503 with `Retry-After`, `dbFailure:
  'statement_timeout'`) except the English "canceling statement due to user request" (500). Under
  another locale an administrator's cancel would answer 503 instead of 500, and the log line would name
  it a timeout. The test database pins this (`SHOW lc_messages`, `platform/db/db-unavailable`).
- **Migrations are hand-written SQL** in `packages/core/prisma/migrations/`, committed together
  with `schema.prisma`. CHECK constraints and partial indexes cannot be expressed in the Prisma
  schema and are added by hand. Apply them with `prisma migrate deploy` (`pnpm db:deploy`).
- **New event type:** the type must be allowed by `outbox_events_type_check` before anyone writes
  it, and the worker must handle it before the APIs emit it. Deploy order: migration -> worker ->
  APIs.
- **`TRUST_PROXY` behind a load balancer.** Set it to the balancer's addresses or networks, or every client
  behind it shares one rate-limit count; never to a range clients reach the APIs from directly, or a client
  can choose its own IP with `X-Forwarded-For`.
- **Worker stop:** `SHUTDOWN_TIMEOUT_MS` defaults to 35 s, longer than the 30 s batch transaction.
  The container grace period between SIGTERM and SIGKILL must be at least 35 s (Docker defaults to
  10 s, Kubernetes to 30 s), otherwise a batch is killed mid-flight. The APIs default to 10 s.
- **`order_items_quantity_max_check` (`quantity <= 10000`, the value of `MAX_ORDER_QUANTITY`,
  F1, migrations `20261212190000_order_item_quantity_max` and
  `20261213120000_order_item_quantity_max_not_valid`):** the CHECK is `NOT VALID`, so it applies on any
  existing database: every new or changed line is checked, lines stored before the limit are kept and
  old orders with them stay readable. The first file was edited after it reached `main` (it used to
  validate existing rows and failed on a line above 10000); the second brings a database that applied
  the old version to the same state. On such a database `prisma migrate deploy` just applies the second
  file; `prisma migrate dev` reports the first one as modified. To silence that without a reset, set
  its checksum to the new file's: `UPDATE _prisma_migrations SET checksum = '<sha256 of migration.sql>'
  WHERE migration_name = '20261212190000_order_item_quantity_max';`. Where the old version failed
  (a line above 10000), `migrate deploy` refuses with P3009 until
  `prisma migrate resolve --rolled-back 20261212190000_order_item_quantity_max`; deploy then applies
  both files.
- **`product.created` event (F10, migrations `20261212200000_product_created_event` and
  `20261212200500_product_created_event_validate`):** the first re-adds `outbox_events_type_check`
  with the fourth type as `NOT VALID` (no table scan under the lock), the second runs
  `VALIDATE CONSTRAINT`. Deploy order: migrate -> worker -> private-api, so the worker can handle
  the event before the private-api writes it.
  The comment in `20261212200500_product_created_event_validate/migration.sql` says each migration
  file is applied as one transaction. That is wrong for Prisma 7.10 (see the next item): each
  statement commits on its own. The split is still right, as a step that can fail and be redeployed
  on its own; the comment stays because editing an applied migration changes its checksum.
- **Optional `Idempotency-Key` on private-api `POST /products` (migrations
  `20261213140000_product_idempotency_key`, `20261213140100_product_idempotency_key_check_validate`,
  `20261213140200_product_idempotency_key_unique`):** the first adds the two nullable columns and the
  key/hash CHECK `NOT VALID` in one `ALTER TABLE`, the second validates the CHECK under SHARE UPDATE
  EXCLUSIVE, the third builds the unique index `CONCURRENTLY`. Migrate first, then deploy private-api.
  Prisma 7.10 runs each statement of a migration file on its own, not as one transaction (measured with
  `prisma migrate deploy`): that is why the `CONCURRENTLY` build can run from a migration at all, and
  why the first migration is a single statement, so a `lock_timeout` leaves nothing half applied and
  `prisma migrate resolve --rolled-back 20261213140000_product_idempotency_key` then a redeploy is
  safe. The index build lets reads and writes go on, but holds SHARE UPDATE EXCLUSIVE on `products`
  until it ends: VACUUM (autovacuum too), ANALYZE and DDL on `products` wait for it. A failed build
  leaves an INVALID `products_idempotency_key_key`: drop it with
  `DROP INDEX CONCURRENTLY "products_idempotency_key_key";` (a plain `DROP INDEX` takes ACCESS EXCLUSIVE
  and blocks every query on `products`), then `prisma migrate resolve --rolled-back
  20261213140200_product_idempotency_key_unique` and deploy again.
  A local database that applied the earlier three-statement version of the first file holds the same
  schema; `prisma migrate dev` reports that file as modified. To silence it without a reset, set its
  checksum to the new file's: `UPDATE _prisma_migrations SET checksum = '<sha256 of migration.sql>'
  WHERE migration_name = '20261213140000_product_idempotency_key';` (likewise for
  `20261213140200_product_idempotency_key_unique`, whose comment changed).
- **Outbox retry pause and cleanup (F11, F13, migration `20261212210000_outbox_retry_and_cleanup`):**
  adds `outbox_events.next_attempt_at` and a partial index on `processed_at`. Migrate first, then
  deploy the worker and the APIs: the new code reads `RETURNING next_attempt_at` and fails against
  a database without the column. New worker env vars (see `apps/worker/.env.example`):
  `MAX_ATTEMPTS` now defaults to 10 (pauses of 2 s, 4 s, ... 512 s, about 17 minutes before an
  event is dead), `OUTBOX_RETENTION_HOURS` (default 168, processed events older than this are
  deleted) and `OUTBOX_CLEANUP_INTERVAL_MS` (default 3600000, how often the cleanup runs).
- **Request id on outbox events (migrations `20261215120000_outbox_request_id`,
  `20261215120100_outbox_request_id_check`, `20261215120200_outbox_request_id_check_validate`):**
  the first adds the nullable `outbox_events.request_id` (a catalog change, no rewrite, under
  `lock_timeout`), the second adds `outbox_events_request_id_check` (`request_id <> ''`) `NOT VALID`,
  the third validates it under SHARE UPDATE EXCLUSIVE. Migrate first, then deploy the worker and the
  APIs: the APIs write the column and the worker reads it, and both fail against a database without
  it. After a `lock_timeout` on the first or second file: `prisma migrate resolve --rolled-back
  <migration>`, then deploy again. New env vars of every app: `SLOW_QUERY_MS` (default 200) and
  `SLOW_REDIS_MS` (default 50). The request id log field is renamed from Fastify's `reqId` to
  `requestId`: update saved log queries and alerts that filter on `reqId`.
- **Dead outbox events** (attempts exhausted) are not retried automatically; how to find and replay
  them is in the [worker README](apps/worker/README.md).

## Further reading

- [System walkthrough](packages/core/docs/system-walkthrough.md): the big picture, requests,
  idempotent orders, the status machine, the outbox, the cache, tokens, code layout.
- [public-api README](apps/public-api/README.md) and [how it works](apps/public-api/docs/how-it-works.md)
- [private-api README](apps/private-api/README.md) and [how it works](apps/private-api/docs/how-it-works.md)
- [worker: how it works](apps/worker/docs/how-it-works.md) and [worker README](apps/worker/README.md)
- [@orders/core README](packages/core/README.md), [@orders/contracts README](packages/contracts/README.md)
- [Load test](load-test/README.md): how to run it and the last results
- Plans: [core restructure](packages/core/docs/2026-12-12-core-restructure-plan.md),
  [fixes](packages/core/docs/2026-12-12-fixes-plan.md),
  [OpenAPI](packages/core/docs/2026-12-12-openapi-plan.md)
