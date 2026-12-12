---
name: code-structure
description: Orders Lab source layout rules — packages (contracts, core) and apps, modules with services/repositories/entities, platform and shared, tests next to the code, import directions, file naming, pinned paths. Use when creating, moving or reviewing files in this monorepo.
---

# Code structure

## Packages
| Package | Contains | May import |
|---|---|---|
| `packages/contracts` (`@orders/contracts`) | Zod schemas of HTTP requests/responses and events + types inferred from them. Also consumed by the frontend. | `zod` only |
| `packages/core` (`@orders/core`) | everything else: modules, platform, shared, Prisma schema and migrations, test helpers | `@orders/contracts`, its own dependencies |
| `apps/public-api`, `apps/private-api`, `apps/worker` | wiring only: entry point, config, routes, auth hooks | `@orders/core`, `@orders/contracts` |

No other packages. A new package needs a second real consumer and the user's approval.

## `packages/contracts/src`
```
contracts/src/
├── index.ts
├── catalog/   auth/   orders/   events/   shared/      one folder per module + events + shared
│   └── <name>.contracts.ts  +  <name>.contracts.test.ts
```
Only Zod schemas, constants they need (`EVENT_TYPES`, limits) and `z.infer` types. No logic, no Node APIs (`node:*`), no imports from `@orders/core`.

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
│       ├── services/       <name>.service.ts       business rules, owns the transaction
│       ├── repositories/   <name>.repository.ts    the only code that touches Prisma / SQL
│       ├── entities/       <name>.entity.ts        domain types + pure rules, no I/O
│       ├── mappers/        <name>.mapper.ts        entity → contract DTO
│       └── cache/          <name>.cache.ts         module-specific cache keys and wrappers
├── platform/                                   technical plumbing, no business words
│   ├── db/  cache/  logger/
│   ├── http/{app,errors,request}/
│   └── process/{env,lifecycle}/
├── shared/                                     small code every module uses
│   ├── errors/        domain errors, DB error detection
│   └── pagination/    cursor, Page<T>, page DTO
└── testing/          → @orders/core/testing    test DB/Redis/HTTP helpers + global-setup.ts
packages/core/prisma/  schema.prisma, migrations/, seed.ts
```
- A module has only the inner folders it needs (`outbox` has just `repositories/`). An empty folder is never created.
- Inner folders of a module are fixed: `services/`, `repositories/`, `entities/`, `mappers/`, `cache/`. Never `helpers/`, `utils/`, `common/`, `lib/`.
- A folder holds at most 7 source files (tests and `testing/` not counted). Past that, split it by flow: `orders/services/create/`.
- A service or repository file over ~200 lines is split by flow the same way.

## Apps
```
apps/<app>/src/
├── server.ts | main.ts     entry point (pinned)
├── app.ts                  builds the Fastify app (APIs only)
├── config.ts
├── types.ts
├── auth/                   auth hooks of this app
├── routes/                 <name>.ts route plugins + request schemas
└── testing/                test helpers of this app
```
The worker keeps its loop files under `src/outbox/` and `src/events/`. Apps hold no business rules: a route parses the request, calls a service from `@orders/core`, maps the result with a mapper.

## Import directions
```
apps  →  @orders/core (index | http | process)  →  @orders/contracts
inside core:  modules → platform → shared → contracts
              modules → shared
```
- Another module is imported only through its `index.ts`: `../catalog/index.ts`, never `../catalog/repositories/product.repository.ts`.
- Allowed module → module imports: `orders → catalog`, `orders → outbox`, `catalog → outbox`. `auth` and `outbox` import no module. A new edge needs the user's approval; a cycle is never allowed.
- `platform` never imports `modules`. `shared` never imports `platform` or `modules`.
- Inside a module: `services → repositories → platform/db`; `services → entities`; `repositories → entities`; `mappers → entities + contracts`. Entities never import repositories, services, Prisma, Redis or Fastify.
- Only `*.test.ts` files and files inside a `testing/` folder may import from `testing/`.
- Code reachable from `src/process.ts` and `src/index.ts` must not load Fastify at runtime.
- Exceptions, both deliberate: the package entries (`src/index.ts`, `src/http.ts`) may import a module's inner files, because `http.ts` going through a module `index.ts` would load services and Prisma into `@orders/core/http`; `prisma/seed.ts` may import the exact helpers it must share with the app (`auth/services/password.ts`) so seeded data is produced the same way.
- The rules are written down in `.dependency-cruiser.cjs` (not active until typescript 7.1; see its header).

## Tests live next to the code
- `foo.ts` is tested by `foo.test.ts` in the same folder.
- A test covering a whole folder is named after the folder (`services/catalog.test.ts`).
- A service with several flows may have one test file per flow: `order.service.create.test.ts`, `order.service.read.test.ts`.
- Tests of an entry point sit next to it (`src/index.test.ts`, `src/process.test.ts`, `apps/*/src/app.test.ts`).
- Helpers shared by several tests go to the package's `src/testing/`; `global-setup.ts` lives there and is pinned by `vitest.config.ts`.
- There is no top-level `test/` folder.

## Files
- kebab-case. Role suffix in modules and contracts: `.service.ts`, `.repository.ts`, `.entity.ts`, `.mapper.ts`, `.cache.ts`, `.contracts.ts`, `.test.ts`. Platform, shared and app files have no suffix and are named after their main export (`create-http-app.ts` exports `createHttpApp`).
- Services export named functions taking `(deps, input)`. Repositories export one `const <name>Repository` object whose methods take the client first, typed `Tx`: named `tx` when the method only makes sense inside a transaction (locks, writes that must commit with others), `db` when the service may pass either `deps.prisma` or `tx`.
- Small helpers a service needs and that are neither a scenario nor an entity stay next to the service without a role suffix (`auth/services/password.ts`).

## Pinned paths — never move outside an approved plan
A file whose path is written outside its own imports:
- entries in `package.json` `exports`, `main`, `scripts`: `src/index.ts`, `src/http.ts`, `src/process.ts`, `src/testing/index.ts`, `apps/*/src/server.ts`, `apps/*/src/app.ts`, `apps/worker/src/main.ts`, `prisma/seed.ts`;
- paths in tool configs: `prisma.config.ts`, `vitest.config.ts` (`globalSetup`, `include`), `tsconfig.json`;
- paths that tests or helpers assert or spawn as strings (`src/server.ts` in `startServiceProcess`; folders scanned by the "no Fastify in process entry" test: `platform/process/`).

## Public API
Other packages and apps import only `@orders/<pkg>` and the subpaths listed in its `package.json` `exports`. A restructure must not change the names exported by any entry.

## Migration status
Phase 1 is done: the old packages are merged into `packages/core` and tests sit next to the code. Phase 2 (`packages/core/docs/2026-12-12-core-restructure-plan.md`) still splits services from repositories and moves `modules/types.ts` into entities. Until it finishes:
- audits report the deviations that plan lists as **pending migration**, not as violations;
- new code follows the target layout.

## Restructuring
Moving files is a refactor: follow `safe-refactor`.
