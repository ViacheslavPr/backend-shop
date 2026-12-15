# Moving to the contracts + core structure (modules / platform / shared)

Date: 2026-12-12. Branch: `refactor/core-structure`.
Order in every task: `structure-keeper` (or by hand following `safe-refactor`) → `code-reviewer` in "Refactor tasks" mode → commit.
This is a refactor: behavior, export signatures, SQL and test assertions do not change. Exceptions are listed explicitly in the task.

## What we decided and why

| Decision                                                                                                                                                             | Why                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Was 3 apps + 6 packages → now 3 apps + 2 packages: `@orders/contracts` and `@orders/core`                                                                            | 4.3k lines of code do not justify 6 sets of `package.json`/tsconfig/vitest; the packages are not published and are tested against one database |
| `contracts` stays a separate package                                                                                                                                 | it has a second consumer, the frontend; it depends only on `zod`                                                                               |
| `entities` is not a separate package but a folder in the module                                                                                                      | one consumer (`core`); the frontend works with DTOs from the contracts, not with entities                                                      |
| The apps (`public-api`, `private-api`, `worker`) stay as they are                                                                                                    | these are three deployments; they hold only wiring: entry, config, routes, auth hooks                                                          |
| Microservices: no                                                                                                                                                    | at the current size they bring three databases, a broker and eventual consistency with no benefit                                              |
| Inside `core`: `modules/<module>/{services,repositories,entities,mappers,cache}`                                                                                     | clear to someone coming from the frontend; a module = a feature folder                                                                         |
| `platform/` is technical code (db, cache, http, process, logger), `shared/` is code shared by modules (errors, pagination)                                           | `platform` knows no business words and does not import `modules`                                                                               |
| Tests next to the code: `foo.ts` + `foo.test.ts`, helpers in `src/testing/` (superseded by Task 2.8: one folder per unit)                                            | easier to find a test, and you can see what is not covered                                                                                     |
| Role suffixes: `.service.ts`, `.repository.ts`, `.entity.ts`, `.mapper.ts`, `.cache.ts`, `.contracts.ts` (superseded by Task 2.8: the folder name carries no suffix) | the file's role is visible from its name                                                                                                       |
| The service owns the transaction and passes `tx` to the repositories                                                                                                 | writing the order and the outbox event stay atomic                                                                                             |
| Services are functions `(deps, input)`; a repository is an object `<name>Repository` with methods `(tx, …)`                                                          | no classes and no DI container                                                                                                                 |
| HTTP error handling lives in `platform/http/errors` and is wired in `createHttpApp`                                                                                  | one place for both APIs                                                                                                                        |

The rules are written down in `.claude/skills/code-structure`, `typescript-rules`, `project-conventions`, `safe-refactor`, `safe-execution`, `real-tests` and in the agents.

## Target structure

Superseded by Task 2.8: every unit is now a folder (`<unit>/index.ts` + `index.test.ts`), with no role suffix. The file names below are the layout before 2.8.

```
packages/contracts/src/{auth,catalog,orders,events,shared}/<name>.contracts.ts (+ .test.ts)
packages/core/
├── prisma/            schema.prisma, migrations/, seed.ts, schema tests
├── src/
│   ├── index.ts  http.ts  process.ts          entry points
│   ├── modules/{catalog,auth,orders,outbox}/
│   │   ├── index.ts  types.ts
│   │   └── services/  repositories/  entities/  mappers/  cache/
│   ├── platform/{db,cache,logger,http/{app,errors,request},process/{env,lifecycle}}
│   ├── shared/{errors,pagination}
│   └── testing/{db,redis,http}  global-setup.ts  index.ts  prepare.ts
apps/<app>/src/  server.ts|main.ts  app.ts  config.ts  types.ts  auth/  routes/  testing/
```

## Phase 1: merging the packages (done)

- A one-off script, driven by a move map, moved the files and recalculated all paths (`import`, `export … from`, `new URL(…, import.meta.url)`). Like the other migration scripts it was a one-off tool and is not kept in the repo.
- Baseline before the move: 81 test files, 1903 tests, all green; the full list of test names and of the exports of each entry.
- After: 81 / 1903, all green, `tsc` clean in 5 packages. Exports of `@orders/core` = the union of the old `database`, `logger`, `cache`, `business-logic`; `/http` = the old `http-kit`; `/process` = the old `http-kit/process`.
- Changed assertions (public API of the old packages, meaning kept): 8 tests in `prisma/schema.test.ts`, `prisma/core-schema.test.ts`, `prisma/seed.test.ts`, `src/process.test.ts`. 37 tests renamed (package names in the titles).

## Phase 2: modules: services / repositories / entities

Each task is one module. After each one: `tsc`, all tests (count and names equal to the previous step), review, commit.

Superseded by Task 2.8: the `.service.ts` / `foo.ts` + `foo.test.ts` file names in tasks 2.2-2.5 were replaced with one folder per unit.

The Phase 1 review (APPROVE after fixes) found import-direction violations that were not in the original plan. They have been added to tasks 2.0, 2.1, 2.3, 2.6.

### Task 2.0: safety test "no Fastify" (a new test, not a refactor)

- In `src/process.test.ts`: a child process with a resolve hook that throws on `fastify` imports `@orders/core` and `@orders/core/process`; both must load. The same technique as in `prisma/core-schema.test.ts` for the generated client.
- Why: after the merge `fastify` became a dependency of `core`, and the worker loads `@orders/core`; a static folder scan does not catch this.

### Task 2.1: shared and types

- `DomainErrorCode`, `NotFoundEntity` → `shared/errors/types.ts`. After this `platform/http/errors` does not import `modules/`.
- `Page<T>`, `CursorPosition`, `PageDto` → `shared/pagination/types.ts`. After this `shared/pagination/page-dto.ts` does not import `platform/`.
- `Deps`, `Tx` → `platform/db/types.ts`.

### Task 2.2: outbox

- `repositories/append-outbox-event.ts` → `repositories/outbox.repository.ts` (`outboxRepository.append(tx, type, payload)`).
- `EventPayload` → `modules/outbox/types.ts`. `modules/outbox/index.ts` is the module's public API.
- The `appendOutboxEvent` export from `@orders/core` is kept (the worker and the tests use it).

### Task 2.3: catalog

- `services/{create,get,list,update-product-price}.ts` → `services/catalog.service.ts`.
- Prisma queries and `SELECT … FOR NO KEY UPDATE` → `repositories/product.repository.ts`.
- `Product` → `entities/product.entity.ts`; inputs → `modules/catalog/types.ts`.
- `platform/cache/{invalidate,read-through}.ts` import `CATALOG_GENERATION_KEY` from `modules/catalog/cache/catalog-keys.ts` (platform → modules). The generation key is passed as a parameter from `catalog.cache.ts`; `platform/cache` only knows "there is a generation key", without the word catalog.
- `catalog-keys.ts` → `cache/catalog-keys.cache.ts` (role suffix).
- **Deviation (accepted during execution):** instead of a parameter, `read-through.ts` and `invalidate.ts` were moved to `modules/catalog/cache/*.cache.ts` together with the types `ReadThroughSpec`, `Decoded`, `Snapshot`, `PendingWrite` (→ `modules/catalog/types.ts`). Reason: both are used only by the catalog, and a parameter would have changed the public signatures of `readThrough`/`invalidate` from `@orders/core`. What remained in `platform/cache` is the Redis client, the URL, `CacheDeps`/`CacheLog` and `LoggableError`.

### Task 2.4: auth

- `register-user`, `verify-credentials` → `services/auth.service.ts`; `password.ts` stays next to it.
- `issue`/`rotate`/`revoke-refresh-token` → `services/refresh-token.service.ts`.
- `repositories/refresh-token-store.ts` → `repositories/refresh-token.repository.ts`; user queries → `repositories/user.repository.ts`.
- `User` → `entities/user.entity.ts`.
- Done: `prisma/seed.ts` hashes passwords through `modules/auth/services/password` (remove the second argon2 configuration). This changes the seed's behavior only if the parameters differ: compare them first, and if they differ, stop and ask.

### Task 2.5: orders

- `services/create/*` → `services/order.service.ts` (create + replay + merge items); if over 200 lines, `services/create/`.
- `services/read/*` → into `order.service.ts` (get, getById, list).
- `services/status/*`, `services/history/*` → `services/order-status.service.ts`.
- `repositories/{insert-order,order-reader,order-total,order-row-mapper,status-history-reader}.ts` → `repositories/order.repository.ts`, `repositories/order-status.repository.ts`.
- `entities/{status-transitions,order-request-hash}.ts` → `entities/order-status.entity.ts`, `entities/order.entity.ts`; `Order`, `OrderItem`, `StatusHistoryEntry` go there too.
- `modules/types.ts` is deleted (everything is split across the modules).

### Task 2.6: boundary check

- **User's decision (superseded):** no dependency-cruiser (it does not work with typescript 7.0). Boundaries are held by review and by the `structure-keeper` audit.
- Done: `dependency-cruiser` 18.9.1 and `pnpm lint:deps` (`b2d411d`), with the swc parser; the user approved both new dependencies (`dependency-cruiser` and `@swc/core`). Rules tightened, one fixture tree per rule (`a998df7`).
- Done: the test now reads "the db testing barrel (src/testing/db) exports exactly its documented runtime API" (`3711eb3`).
- Done: the "Migration status" section of `code-structure` is removed after the audits of 2026-12-13 (the last one, on `ec40cf1`, had one blocking finding, fixed with the removal).

### Task 2.7: closing the structure-keeper audit

The audit after 2.5 returned NOT CLEAN. What was done:

- **A1.** `orders/mappers/order-row.mapper.ts` was moved into the new `repositories/order-read.repository.ts` (`orderReadRepository`: findById, findByIdForUser, getExisting, findPage), where row parsing became private. `order.repository.ts` kept the writes and the short selects. `shared/errors/db-errors.ts` moved to `platform/db/db-errors.ts` (shared no longer touches Prisma). Added `SqlFragment` to `platform/db/types.ts`, so `orders/types.ts` does not import Prisma. `getTotalMinor(db: Tx)`. catalog exposes only `findProductPrices`. Added the type `OrderStatusChange`, moved `CurrentOrderStatus` to `orders/types.ts`, and the seed imports `computeOrderRequestHash` from `orders/index.ts`. The result of `findByIdempotencyKey` became `readonly` (only the type changes).
- **A2.** Types moved to their proper places. The process config, env shape and shutdown moved from `platform/http/types.ts` to `platform/process/types.ts`. The test helper types (`LogLine`, `LogSink`, `ServiceExit`, `ServiceProcess`, `ServiceProcessOptions`) and `DbErrorInfo` from `prisma/types.ts` moved to `src/testing/types.ts`. `EventType` from `contracts/src/types.ts` moved next to `EVENT_TYPES` in `events/event.contracts.ts`, and `contracts/src/types.ts` was deleted. In the seed the type `Transaction` was replaced with `Tx`. `computeOrderRequestHash` takes `OrderItemRequest[]`.
- **A3 (tests).** Mixed imports of the form `import { a, type B }` were split into a separate `import type` (12 files). The status history blocks moved to `order-status.service.history.test.ts` (test names unchanged). `contracts-seam.test.ts` and `db-clock.test.ts` moved to `prisma/`; the first now imports `@orders/contracts`. The outbox envelope test was renamed to `outbox.repository.envelope.test.ts`. Exported test helper types were gathered in `src/testing/types.ts` (in contracts, `IssueSummary`), the duplicate `ItemRow` was removed, and the local schema test types with a different shape got a prefix (`SchemaProductRow`, `SchemaHistoryRow`, `SchemaUserRow`, `SchemaTokenRow`). The outbox test uses `Tx`. The static check "no Fastify in /process" now also looks at `platform/process/types.ts` (+1 test, 958 in total).
- **A4 (repeat audit).** `outbox.repository.envelope.test.ts` → `prisma/outbox-envelope.test.ts` (a seam test for outbox ↔ contracts; it calls the services of three modules). `testing/http/testing-helpers.test.ts` → `http.test.ts`. `GateEnding`, `ColumnRow` (was in two tests) and `OrderKeys` moved to `testing/types.ts`. `GateRollback` was extracted to `testing/gate-rollback.ts`. `newOrderKeys` was extracted to `order-helpers.ts`; in Vitest each file is isolated, so the counter behaves like the previous two copies. Added `NewUser` to `auth/types.ts`. In `refreshTokenRepository.insert` the client is named `db`. `FixtureOrder.items` uses `OrderItem[]`.
- **Flaky test (fixed later, in F15 `7c14a06`):** `changeOrderStatus: concurrency …` sometimes failed with "Timed out waiting for 2 backends blocked on a lock" (`waitForLockWaiters`, 10 s). It failed once at step 2.2 and once at A4, both times under parallel load; reruns were green.
- **Deviation from 2.5, accepted:** `order-request-hash.entity.ts` stays a separate file (it has its own test and the seed uses it). `orderRepository.userExists` reads `users` inside orders, because there is no orders → auth link.

### Task 2.8: every unit in its own folder (user's decision 2026-12-12)

- Rule: a unit is a folder named without the role suffix, with `index.ts` and `index.test.ts` inside. If there are many tests, the extra files go in `<unit>/tests/<flow>.test.ts`. Seam tests between modules go in `src/seams/<name>/index.test.ts`.
- Applied to contracts, core and the three apps. One-off scripts built the old → new move map, moved the files and fixed the paths in imports and in `new URL(…, import.meta.url)`; they are not kept in the repo.
- Only entries, `types.ts` and the pinned `testing/` files remain as flat files.
- The tests `prisma/{outbox-envelope,db-clock,contracts-seam}` moved to `src/seams/`. `env.test.ts` was split: the `parseEnv error format` block is now in `parse-env/index.test.ts`, the rest in `env-schemas/index.test.ts`.
- In the apps, route tests are split by route: `routes/orders/tests/{create,read,change-status}.test.ts`; the private-api test `catalog-cache-seam` moved to `seams/catalog-cache/`.
- Verification:
  - the names of all tests before and after match in all five packages: contracts 297, core 958, public-api 299, private-api 190, worker 163; `tsc` clean;
  - the only edit inside a test is the expected file name in a stack trace (`describe-failure/index.test.ts`).
- Updated the skills `code-structure`, `real-tests`, `safe-refactor`, `typescript-rules` and the agents `test-writer`, `structure-keeper`.
- From the review:
  - tests that checked another unit were moved to their own units: `DOMAIN_ERROR_STATUS` → `domain-error-status/`, `UnauthorizedError class` → `unauthorized-error/`, `GET /health` → `health/`, the `ConfigError` test → `config-error/` (new name: `ConfigError is an Error carrying the given message`);
  - the combined `testing/http/index.test.ts` was split into `log-sink/`, `problem/`, `free-port/`, `service-process/`;
  - brought in line with the new `project-conventions` rules: the agents `code-reviewer`, `code-writer`, `structure-keeper` and outdated comments.
- Done (F17, `039c3d6`): the helpers `parseBase`, `configErrorMessage` and others, copied in `env-schemas/` and `parse-env/`, were extracted to `src/testing/env/`.

## Resolved questions

- Decided (coordinator, 2026-12-13), done in `a14b072`: the apps' `AppDeps` and `AppConfig` are renamed per app, `PublicAppDeps`/`PublicAppConfig` and `PrivateAppDeps`/`PrivateAppConfig`. The two shapes differ and private-api sees both (its catalog-cache seam imports `@orders/public-api/app`; since 2026-12-13 it no longer does, apps never import each other), so one name could not stay. This renames exported app types; nothing outside the repository imports them.
- Decided: `/dev:review` (the user's global skill) does not review this repository; it is reviewed by its own `code-reviewer` agent and the project skills. Its rule 31 (Joi/Yup at the controller) and rule 6 (no abstraction with a single implementation) do not apply here: requests are validated with Zod through `parseRequest`, and the repository layer is required by `code-structure`. The global skill stays unchanged.
- Done (F16, `5a8ac76`): `INT4_MAX` was declared in six places (contracts and core); there is now one, exported from `@orders/contracts`.
- Done (`1504369`, JSDoc merged in `cc0fb10`): `ALLOWED_TRANSITIONS` stays in the entity. The contracts carry `OrderStatus` only; if the frontend ever needs the transitions, they move to contracts then.
- Done: `statement_timeout` on every Postgres connection, a statement-timeout cancel answered 503 (`14fbd17`); only that cancel is a 503 and it is logged as `dbFailure: 'statement_timeout'` (`817ee0c`); the statement timeout is pinned below the transaction timeout, 4 s / 5 s in the APIs and 25 s / 30 s in the worker, tested end to end at that ratio (`e39deb0`).
