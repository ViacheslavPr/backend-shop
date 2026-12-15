---
name: code-structure
description: Orders Lab source layout rules — packages (contracts, core) and apps, modules with services/repositories/entities, platform and shared, one folder per unit with index.ts + index.test.ts, import directions, file naming, pinned paths. Use when creating, moving or reviewing files in this monorepo.
---

# Code structure

## The unit folder (applies everywhere in `src/`)

Every unit of code is a **folder named after it** holding `index.ts` (the code) and `index.test.ts` (its tests):

```
services/order/
├── index.ts            the code
├── index.test.ts       its tests
└── tests/              extra test files when one index.test.ts is too big
    ├── create.test.ts
    └── read.test.ts
```

- The folder name is the unit name in kebab-case **without a role suffix**: the parent folder already says the role (`services/order/`, `repositories/order-read/`, `entities/order-status/`, `cache/catalog-keys/`).
- `index.test.ts` tests what `index.ts` exports. A unit with several flows keeps the main tests in `index.test.ts` (or none, if every flow has its own file) and puts each extra flow in `tests/<flow>.test.ts`. Never `order.service.create.test.ts`, never a test outside the unit folder.
- A unit with no tests of its own (a type-only or trivial helper covered by its user) is still a folder with `index.ts`.
- Files that stay flat files: package and app entries (`src/index.ts`, `http.ts`, `process.ts`, `apps/*/src/{server,app,main}.ts` and their `*.test.ts`, the APIs' script entry `apps/<api>/src/openapi-update.ts`), `types.ts` of a module or folder, `packages/core/src/testing/{index,prepare,global-setup}.ts` (pinned by core's `package.json` exports), test fixtures under `fixtures/`.
- Tests of the joint between several modules (no single owner) live in `src/seams/<name>/index.test.ts`.
- A group folder inside `testing/` (`testing/db/`, `testing/http/`, `testing/redis/`) may have an `index.ts` barrel re-exporting its unit folders; it owns no tests, each unit tests itself.

## Packages

| Package                                              | Contains                                                                                                     | May import                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `packages/contracts` (`@orders/contracts`)           | Zod schemas of HTTP requests/responses and events + types inferred from them. Also consumed by the frontend. | `zod` only                                |
| `packages/core` (`@orders/core`)                     | everything else: modules, platform, shared, Prisma schema and migrations, test helpers                       | `@orders/contracts`, its own dependencies |
| `apps/public-api`, `apps/private-api`, `apps/worker` | wiring only: entry point, config, routes, auth hooks                                                         | `@orders/core`, `@orders/contracts`       |

No other packages. A new package needs a second real consumer and the user's approval.

The root `scripts/` folder (repository tooling, not a package) follows the same unit-folder layout: one folder per unit (`index.ts`, `index.test.ts`, its `fixtures/` if any) and one `scripts/types.ts` for every named type.

## `packages/contracts/src`

```
contracts/src/
├── index.ts
├── auth/  catalog/  events/  health/   one domain, one schema file → index.ts + index.test.ts in the domain folder
├── orders/  shared/              several schema files → a unit folder each: orders/order/, orders/order-status/,
│   └── <name>/index.ts + index.test.ts           shared/headers/, shared/limits/, shared/pagination/, shared/params/,
│                                                 shared/problem/, shared/text/
└── testing/                      test-only helpers of the contracts tests (iso-timestamp/, issues/, not-plain-text/)
                                  + types.ts
```

Only Zod schemas, constants they need (`EVENT_TYPES`, limits) and `z.infer` types. No logic, no Node APIs (`node:*`), no imports from `@orders/core`. The exception is `testing/`: helpers with logic, imported only by the contracts' own `*.test.ts` files and never exported from the entry.

## `packages/core/src`

```
core/src/
├── index.ts          → @orders/core            (no Fastify at runtime)
├── http.ts           → @orders/core/http       (Fastify app, errors, request parsing)
├── process.ts        → @orders/core/process    (env + shutdown, no Fastify; used by the worker)
├── modules/
│   └── <module>/                               catalog, auth, orders, outbox
│       ├── index.ts                            the module's public API
│       ├── types.ts                            non-entity types of the module (inputs, deps, row shapes)
│       ├── services/<name>/        business rules, owns the transaction
│       ├── repositories/<name>/    the only production code (with platform/db/) that touches Prisma / SQL
│       ├── entities/<name>/        domain types + pure rules, no I/O
│       ├── mappers/<name>/         entity → contract DTO (raw DB rows are narrowed inside the repository)
│       └── cache/<name>/           module-specific cache keys and wrappers
├── platform/                                   technical plumbing, no business words; each file is a unit folder
│   ├── db/  cache/  logger/                    platform/db/db-errors/index.ts,
│   │                                           platform/cache/redis-client/index.ts,
│   │                                           platform/logger/throttled-warn/index.ts, …
│   │                                           (logger/: create-logger, log-levels, log-context (the request
│   │                                            context the mixin reads), duration, timed-operation, throttled-warn;
│   │                                            db/: also slow-query; cache/: also slow-commands)
│   ├── http/{app,errors,request,openapi}/<name>/   platform/http/errors/error-handler/index.ts, openapi/build-document/, …
│   │                                           (openapi/: build-document, component-schemas, operation-parameters,
│   │                                            problem-responses, rate-limit-responses, common-headers,
│   │                                            package-version, json-object, docs-routes, document-file;
│   │                                            app/: also rate-limit, rate-limit-store; errors/: also
│   │                                            rate-limited-error)
│   └── process/{env,lifecycle}/<name>/
├── shared/                                     small code every module uses
│   ├── errors/<name>/      domain errors (no Prisma)
│   ├── pagination/<name>/  cursor, page DTO
│   └── read-field/  sha256-hex/  single-flight/  succeeds-within/  time/
├── seams/<name>/index.test.ts                  tests of the joint between modules (outbox envelope, DB clock, contracts,
│                                               operation timing) and repository-wide guards (constants, english-only,
│                                               openapi-schemas, service-readmes)
└── testing/          → @orders/core/testing    test helpers, also unit folders: testing/db/truncate/, testing/order-helpers/,
                                                testing/service-deps/ (service deps with a logger),
                                                testing/openapi/<name>/ (openapi-guard, guard-request-check,
                                                guard-response-check, document-drift, schema-gaps, example-failures,
                                                document-validator, openapi-problems, json-key-paths,
                                                problem-details-json, request-parameter-json)
packages/core/prisma/  schema.prisma, migrations/, seed.ts
```

- `prisma/` is not under `src/`, so the unit-folder rule does not apply: it also holds `seed-data.ts` and `types.ts` (the seed's data and types) and the schema and migration tests (`*.test.ts`, included by core's `vitest.config.ts`).
- A module has only the inner folders it needs (`outbox` has just `repositories/`). An empty folder is never created.
- Inner folders of a module are fixed: `services/`, `repositories/`, `entities/`, `mappers/`, `cache/`. Never `helpers/`, `utils/`, `common/`, `lib/`.
- A module role folder (`services/`, `repositories/`, `entities/`, `mappers/`, `cache/`) holds at most 7 unit folders; `platform/` and `testing/` groups are not limited. Past that, group by flow: `orders/services/create/<unit>/`.
- A unit whose `index.ts` grows over ~200 lines is split by responsibility into two units.

## Apps

```
apps/<app>/src/
├── server.ts | main.ts     entry point (pinned)
├── openapi-update.ts       APIs: `pnpm openapi:update` writes ../openapi.json (the committed document)
├── app.ts                  builds the Fastify app (APIs only)
├── config/                 index.ts + index.test.ts
├── types.ts
├── auth/<name>/            auth hooks of this app
├── routes/<name>/          route plugins (routes/orders/, routes/products/) + routes/request-schemas/;
│                           several route test files → routes/orders/tests/create.test.ts, read.test.ts
├── routes/operations/      the OpenAPI description of every route (OperationSpec list + the document), built from
│                           the same Zod instances the handlers pass to parseRequest; its test checks coverage (onRoute)
├── seams/<name>/           tests that span this app and core packages; never another app (each app tests its own
│                           side of a contract with another app, e.g. routes/products/tests/cache-contract.test.ts)
└── testing/<name>/         test helpers of this app; testing/openapi-guard/ attaches the OpenAPI guard in
                            build-test-app, testing/openapi-violations/ is the Vitest setup file asserting after each
                            test that the guard recorded nothing
```

**Rule: a new route is a new operation.** Every route an API registers gets an `OperationSpec` in
`routes/operations/`, built with the very Zod instances its handler passes to `parseRequest`, and its problem codes from
`PROBLEM_CODE`. Then run `pnpm openapi:update` and commit `apps/<api>/openapi.json`. The coverage test (routes from
`buildTestApp().routes`, collected from the first route on; Fastify runs no onRoute hook for the `/prefix/` twin of a
prefixed `'/'` route, so such a route needs its own request test) fails until the route is described; the guard checks every
response of the route tests against the document; the committed-file test fails until the file is regenerated. Only
`/health` (`LIVENESS_ROUTES`) and the docs routes (`docsRouteKeys`) stay undocumented. A route a test registers itself
lives under `/__test` and is passed to the guard as a test route.
The worker keeps its loop units under `src/outbox/{processing,store}/<name>/`, `src/events/<name>/` and its small helpers under `src/shared/<name>/`. Apps hold no business rules: a route parses the request, calls a service from `@orders/core`, maps the result with a mapper.

## Import directions

```
apps  →  @orders/core (index | http | process)  →  @orders/contracts
inside core:  modules → platform → shared → contracts
              modules → shared
```

- Another module is imported only through its `index.ts`: `../catalog/index.ts`, never `../catalog/repositories/product/index.ts`.
- Allowed module → module imports: `orders → catalog`, `orders → outbox`, `catalog → outbox`. `auth` and `outbox` import no module. A new edge needs the user's approval; a cycle is never allowed.
- `platform` never imports `modules`. `shared` never imports `platform` or `modules`.
- Inside a module: `services → repositories → platform/db`; `services → entities`; `repositories → entities`; `mappers → entities + contracts`. Entities never import repositories, services, Prisma, Redis or Fastify; they may import their module's `types.ts`, type-only.
- Only `*.test.ts` files and files inside a `testing/` folder may import from `testing/`.
- Code reachable from `src/process.ts` and `src/index.ts` must not load Fastify at runtime.
- Exceptions, all three deliberate: the package entries (`src/index.ts`, `src/http.ts`) may import a module's inner files, because `http.ts` going through a module `index.ts` would load services and Prisma into `@orders/core/http`; `prisma/seed.ts` may import the exact helpers it must share with the app (`auth/services/password/index.ts`) so seeded data is produced the same way; the outbox repository (`modules/outbox/repositories/outbox/`), and no other repository, may read `platform/logger/log-context` (AsyncLocalStorage, no I/O) to store the request id with each event, so no service signature has to carry it.
- `pnpm lint:deps` (`.dependency-cruiser.cjs`, run in CI) checks these directions, the module edges as allow-lists (orders -> catalog, outbox; catalog -> outbox; any other module imports none until it is added on purpose), entity purity (no platform, Prisma, pg, ioredis or Fastify, type-only included), mappers importing only their module's entities and contracts, repositories importing only `platform/db/` of platform (the outbox repository also `platform/logger/log-context`, a rule of its own), Prisma loaded only in `repositories/` and `platform/db/`, `testing/` imports, Fastify unreachable from `@orders/core` and `@orders/core/process` (through any chain of imports, type-only included), apps importing only core's entries and never another app (tests included), contracts importing only Zod of npm packages (its tests any npm package, but never core), and cycles. It fails when it could not read a TypeScript file. Every rule has a fixture tree in `scripts/lint-deps/fixtures/rules/<rule>/` with the imports it must refuse and the allowed counterparts; a new rule needs one (a test checks). A deliberate new exception goes into the config with its reason.

## Tests live in the unit folder

- `<unit>/index.ts` is tested by `<unit>/index.test.ts`; extra flows go in `<unit>/tests/<flow>.test.ts` (see "The unit folder").
- A test is never named after a role (`*.service.test.ts`) and never sits beside the unit folder.
- Tests that cover several units of one module belong to the unit they drive; tests of a joint between modules go to `src/seams/<name>/`.
- Tests of an entry point sit next to it (core `src/http.test.ts` and `src/process.test.ts`, contracts `src/index.test.ts`, `apps/*/src/app.test.ts`).
- Helpers shared by several tests go to the package's `src/testing/`; helpers more than one package needs go to core's `src/testing/` and are imported through `@orders/core/testing`. There is one Vitest global setup, core's `src/testing/global-setup.ts`, exported as `@orders/core/testing/global-setup`: `vitest.shared.mts` names it in `databaseTestOptions`, which every package that tests against orders_test spreads into its `vitest.config.ts`. Apps have no `global-setup.ts` of their own.
- There is no top-level `test/` folder.

## Files

- Folders kebab-case (except the Prisma-generated `prisma/migrations/<timestamp>_<snake_case>/`), named after the unit's main export (`create-http-app/` exports `createHttpApp`, `repositories/order/` exports `orderRepository`). No role suffixes (`.service`, `.repository`, …): the role folder carries the role. File names are only `index.ts`, `index.test.ts`, `tests/<flow>.test.ts`, `types.ts`, except the flat files listed in "The unit folder".
- Services export named functions taking `(deps, input)`, optionally followed by an extra typed parameter (`registerUserWithSession(deps, input, now)`). Repositories export one `const <name>Repository` object whose methods take the client first, typed `Tx`: named `tx` when the method only makes sense inside a transaction (locks, writes that must commit with others), `db` when the service may pass either `deps.prisma` or `tx`.
- Small helpers a service needs and that are neither a scenario nor an entity are their own unit folder beside it (`auth/services/password/`).

## Pinned paths — never move outside an approved plan

A file whose path is written outside its own imports:

- entries in `package.json` `exports`, `main`, `scripts`: `src/index.ts`, `src/http.ts`, `src/process.ts`, `src/testing/index.ts`, `src/testing/prepare.ts`, `src/testing/global-setup.ts` (core), `apps/*/src/server.ts`, `apps/*/src/app.ts`, `apps/worker/src/main.ts`, `apps/<api>/src/openapi-update.ts`, `prisma/seed.ts`; the root `package.json` script `scripts/lint-deps/index.ts`;
- paths in tool configs: `scripts/tsconfig.json` and `scripts/vitest.config.ts` (found by location by the root scripts `tsc:scripts` and `test:scripts`), `.dependency-cruiser.cjs` (loaded by path from `scripts/lint-deps/index.ts` and its test), `prisma.config.ts`, `vitest.config.ts` (`include`, `setupFiles`: `apps/<api>/src/testing/openapi-violations/index.ts`), `vitest.shared.mts` (`globalSetup`, by package entry), `tsconfig.json`;
- paths that tests or helpers assert or spawn as strings (`src/server.ts` in `startServiceProcess`, `src/main.ts` in the worker's `testing/worker-process/`; folders scanned by the "no Fastify in process entry" test: `platform/process/`). Paths built with `new URL('…', import.meta.url)` count one more `../` per folder level (`routes/operations/` reads the app's `package.json` this way for `info.version` and names the committed `apps/<api>/openapi.json` as `OPENAPI_FILE`; the Docker images keep each app's `package.json` at that path).

## Public API

Other packages and apps import only `@orders/<pkg>` and the subpaths listed in its `package.json` `exports`. A restructure must not change the names exported by any entry.

## Restructuring

Moving files is a refactor: follow `safe-refactor`.
