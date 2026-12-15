# OpenAPI (Swagger) for public-api and private-api: plan, revision 3

Status: revision 3. The review of the first revision gave the verdict PLAN OK WITH CHANGES, and the changes have been made. The user's decisions are accepted and collected at the end of the document.

## Goal

- Each API gets its own OpenAPI 3.1 document and an interactive UI.
- Schemas in the document come from **the same Zod instances** that the routes pass to `parseRequest`. The document only describes the API and validates nothing.
- Tests fail if the document drifts from the real behavior: a new route appears, or a status, body or header changes.

## Facts (checked in the code and by review scripts)

- Validation. Routes do not set a Fastify `schema`; each handler calls `parseRequest(Schema, request.*)` itself.
- Sources of request schemas:
  - **from core**: `StrictIdParam`, `StrictPageQuery` (`platform/http/request/request-schemas/`; regex → `transform(Number)` → pipe);
  - **from apps**: `StatusPageQuery` and `OptionalIdempotencyKeyHeader` (`IdempotencyKeyHeader.partial()`, `POST /products`) in private-api;
  - **from contracts**: `CreateOrderRequest`, auth requests, response DTOs, and `IdempotencyKeyHeader` (`shared/headers`, moved from public-api: `POST /orders` requires it, private-api's `POST /products` takes it optional; its `.meta` restates the length and pattern for both).

  The routes do not use the contract schemas `IdParam`/`PageQuery` with `z.coerce`, so they do not end up in the document.

- Authentication:
  - public-api: Bearer, only on `/orders*`; `/auth/*` and `/products*` are open. The 401 response contains `WWW-Authenticate: Bearer`.
  - private-api: the `x-api-key` header, an `onRequest` hook on the whole scope; the 401 response carries `WWW-Authenticate: ApiKey header="x-api-key"`.
- `POST /orders`:
  - the `Idempotency-Key` header is required;
  - 201: order created, 200: a repeat with the same key, 409 `IDEMPOTENCY_CONFLICT`.
- Errors are returned as problem+json (`ProblemDetails`). The codes come from `domain-error-status` and `VALIDATION_FAILED`, `BAD_REQUEST`, `UNSUPPORTED_MEDIA_TYPE`, `PAYLOAD_TOO_LARGE`, `INVALID_CURSOR`, `INTERNAL`.
- `x-request-id` arrives in the request and is returned in the response (`REQUEST_ID_HEADER`).

## Decision: option B, the document is built from the schemas, validation does not change

**Option A**: `fastify-type-provider-zod` and Fastify `schema`. Rejected for two reasons:

1. Fastify checks `schema` in preValidation, before the handler calls `authenticate`. A request without a token and with a bad body would start getting 400 instead of 401.
2. fast-json-stringify would be switched on for responses.

**Option B.** `z.toJSONSchema()` is built into Zod 4 and generates JSON Schema 2020-12, which is the OpenAPI 3.1 dialect. But it is a **lossy conversion**; phase O1 (below) takes care of that.

## What is known about `z.toJSONSchema` (checked by the review on Zod 4.6.7)

- In `io: 'input'` mode, constraints after `pipe`/`transform` are lost:
  - `Email`: only `string` remains;
  - `IdempotencyKeyHeader`: `max 200` and the pattern are lost;
  - `limit`: `max 100` and `default 20` are lost;
  - `id`: the int4 bound is lost.

  Solution: an explicit `.meta({ format, maximum, default, description })` on these schemas (O2 used `x-minimum` / `x-maximum` / `x-default` instead, since Zod drops `default` from the input JSON of a transform), plus a test that pins the **exact** JSON of each request schema.

- When generating through the registry, each component gets `$schema` and `$id: "#/components/schemas/X"`. This is invalid, and the generator strips them.
- The same `meta.id` on two different schemas does not raise an error. The generator fails on its own if one id maps to two different JSON shapes. If a schema's input and output differ, they are two different schemas: `X` and `XInput`.
- Path, query and header objects are expanded into separate `parameters`.
- `z.int()` produces bounds of ±2^53, and each `IsoDateTime` repeats a regex about 300 characters long. An `override` removes the regex when `format: date-time` is set.

## Diagrams

### 1. One source: the same Zod schemas validate the request and describe the document

```
              @orders/contracts            core request-schemas         apps request-schemas
              CreateOrderRequest, DTO,     StrictIdParam, PageQuery     StatusPageQuery,
              IdempotencyKeyHeader                                      OptionalIdempotencyKeyHeader
                      │                            │                            │
                      └──────────────┬─────────────┴──────────────┬─────────────┘
                                     │  the same instance         │
                     ┌───────────────▼──────────┐   ┌─────────────▼───────────────┐
                     │ routes/orders/index.ts   │   │ routes/operations/index.ts  │
                     │ parseRequest(Schema, …)  │   │ { path, params: Schema, … } │
                     │  = validation (as before)│   │   = description (new)       │
                     └──────────────────────────┘   └─────────────┬───────────────┘
                                                                  │
                                              buildOpenApiDocument(info, operations)
                                                                  │
                                                       OpenAPI 3.1 document
```

### 2. How the document is built (O1, `platform/http/openapi/build-document`)

```
 OperationSpec ─┬─ params / query / headers ── z.toJSONSchema(io:'input') ── split into parameters[]
                ├─ body ───────────────────── z.toJSONSchema(io:'input') ── requestBody
                └─ responses[status].schema ── z.toJSONSchema(io:'output') ─ responses['200'].content
                                    │
                  schema with .meta({id}) ──► components.schemas[id]  +  { $ref: '#/components/schemas/id' }
                                    │
                  clean up: drop $schema, $id, $defs │ checks: id → one JSON shape,
                                                     │ operationId is unique, {param} in path = params keys
```

### 3. What the client sees

```
  public-api                                   private-api
  ┌────────────────────────────┐               ┌──────────────────────────────────┐
  │ GET /docs         Swagger UI│               │ GET /openapi.json  ← x-api-key   │
  │ GET /openapi.json  open     │               │ (no UI: browser sends no key)    │
  └────────────────────────────┘               └──────────────────────────────────┘
  apps/public-api/openapi.json  ←─ pnpm openapi:update ─→  apps/private-api/openapi.json
                (committed: any API change is visible in the PR diff)
```

### 4. Why the document cannot lie: checks in tests

```
                      ┌─────────────── existing ~490 route tests ───────────────┐
  app.inject(...)  ──►│ route ── onSend guard ──► status is in the document?     │
                      │                          body matches the document's     │
                      │                          JSON Schema (extra field = ✗)?  │
                      │                          content-type matches?           │
                      │                          2xx → request matched document? │
                      └────── violations pile up → afterEach: list is empty ─────┘

  onRoute: all app routes  ══  operations      (new route without a description = ✗)
  @readme/openapi-parser: the document is valid OpenAPI 3.1
  openapi.json in git  ══  generated  ══  served /openapi.json
  examples from .meta pass their own schema
```

### 5. Where things live

```
packages/core/src/platform/http/
├── types.ts                         OperationSpec, ResponseSpec, ApiDocumentInfo
└── openapi/
    ├── build-document/              index.ts + index.test.ts + tests/{components,guards}.test.ts
    ├── problem-responses/           problem+json responses by status and code
    ├── docs-routes/                 /openapi.json (+ Swagger UI as an option)
    └── document-file/               writeOpenApiDocument: writes the committed openapi.json
packages/core/src/testing/openapi/
└── document-drift/                  documentFileDrift: the committed file against the generated document
apps/<api>/src/
├── routes/operations/               description of this API's operations
└── testing/openapi-guard/           attachOpenApiGuard(app, document)
apps/<api>/openapi.json              the committed document
```

## Dependencies (versions checked with `npm view`, installed only with consent)

| Package                        | Version | Module type                | Purpose                                                                      |
| ------------------------------ | ------- | -------------------------- | ---------------------------------------------------------------------------- |
| `@fastify/swagger`             | 9.10.0  | CJS                        | `static` mode: serves our ready-made document, does not touch the routes     |
| `@fastify/swagger-ui`          | 6.1.5   | CJS                        | Swagger UI (the user's choice)                                               |
| `@hyperjump/json-schema` (dev) | 1.18.1  | ESM, `openapi-3-1` dialect | the response guard checks the body against the JSON Schema from the document |
| `@readme/openapi-parser` (dev) | 12.0.0  | ESM                        | structural validity of the document                                          |
| `@redocly/cli` (dev, optional) | 2.91.0  | ESM                        | best-practice lint; not added                                                |

## Architecture (per `code-structure`: each unit is a folder with `index.ts` and `index.test.ts`)

```
packages/core/src/platform/http/
  openapi/build-document/       operations → OpenAPI 3.1: toJSONSchema, $defs → components, stripping $schema/$id, parameters, id conflict check
  openapi/problem-responses/    standard problem+json responses and codes by status
  openapi/docs-routes/          plugin: JSON route always, Swagger UI as an option (public yes, private no)
  openapi/document-file/        serialize and write the document (`pnpm openapi:update`)
  types.ts                      OperationSpec, ResponseSpec, ApiDocumentInfo (per typescript-rules: top-level types.ts)
packages/core/src/testing/openapi/
  document-drift/               documentFileDrift for the "committed file is up to date" test
apps/<api>/src/routes/
  operations/                   description of the API's operations: the same schema instances as in parseRequest
apps/<api>/src/testing/
  openapi-guard/                attachOpenApiGuard(app, document) for tests
```

- `platform` does not import modules. Everything is exported only from `@orders/core/http`; `index.ts` and `process.ts` still do not pull in Fastify.
- `code-structure` is updated in the same phase in which the folders appear.

## Guarantees that the document does not lie

1. **Coverage.** An `onRoute` hook collects the app's routes, and they must match `operations` one to one. Exceptions: `HEAD`, which Fastify generates itself, `/health` (if it is not documented) and the UI prefix.
2. **Validity.** The document passes `@readme/openapi-parser`, and optionally Redocly lint as well.
3. **Responses.** A guard in every test app checks all responses of the existing route tests:
   - the status is in the document for this operation;
   - the body passes **the JSON Schema from the document**, not Zod: Zod `z.object` silently drops extra fields, while `additionalProperties:false` in the output schema catches them;
   - the media type matches; parameters (`; charset=utf-8`) are not compared;
   - a 204 has no body;
   - for 404 and framework errors, where `routeOptions.url` is not set, only `ProblemDetails` is checked.

   Violations are collected in a module-level list in `testing/`, and a shared `afterEach` from `setupFiles` checks that it is empty. Throwing directly in `onSend` is not allowed: Fastify would replace the response with a 500 and the test would fail with a confusing error.

4. **Requests.** If the response is 2xx, the request itself must pass the documented parameters and body. This catches a route that accepts undocumented input.
5. **Tests that bypass `build-test-app`.**
   - `auth/require-api-key` attaches the guard through `attachOpenApiGuard`.
   - `server.test.ts` starts processes and does not get the guard. The plan records this as a deliberate exception.
6. **Examples.** Every `examples` from `meta` is run through its own schema.
7. **Document changes are visible in the PR.** A user decision is needed (section below): the `real-tests` skill forbids snapshot files.
   Decision: the file `apps/<api>/openapi.json` is committed (the user approved an exception to the `real-tests` rule for this file). `pnpm openapi:update` regenerates it, and a test compares the file with the generated document and with the served `/openapi.json`; on a mismatch the test suggests running the script.

## The professional part of the document

- `info.version`, `servers: [{url:'/'}]`, tags `auth` / `products` / `orders`.
- A unique `operationId` in verb+entity form: `createOrder`, `listUserOrders`, `getOrderStatusHistory`.
- Security at the operation level:
  - public: `bearerAuth` globally, `security: []` on `/auth/*` and `/products*`;
  - private: `apiKeyAuth` (`x-api-key`).
- Errors state not only the status but also the `code` (an enum or examples). `VALIDATION_FAILED` is described together with the shape of `details.issues`. Every operation has a 500; operations with a body have 400/413/415; bearer operations have the `WWW-Authenticate` header.
- `Idempotency-Key`: a description, 201 and 200 responses with `OrderDto`, a 409 response.
- Pagination: `cursor` is an opaque base64url string; on the last page `nextCursor: null`; with a bad cursor, 400 `INVALID_CURSOR`.
- `x-request-id` is described as a common request parameter and a response header.
- Not doing, as it is unnecessary: rate limits and deprecation (they are not in the code), client generation (the front end uses the contracts), AsyncAPI (a separate plan if needed).

## Phases (each: tests → code → `code-reviewer` → fixes → commit)

| #   | What                                                                                                                                                                                                  | Status                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O0  | User decisions and installing dependencies                                                                                                                                                            | ✅ Done (`1e39fe7`)                                                                                                                                                                                                                                                                                                                                                                                                              |
| O1  | `platform/http/openapi/build-document` and `problem-responses`, types. Exact JSON snapshots in tests (inline `toEqual`), id conflict check, parameters, validity                                      | ✅ Done (`c0cbd6f`): generator, problem-responses, guards (id on a parameters object, duplicate method+path, recursion without an id, `$id`/`$defs` fields, date-time without regex). Review APPROVE.                                                                                                                                                                                                                            |
| O2  | `.meta` on the schemas actually in use: core request-schemas, app request-schemas, request and response contracts. Test: every schema in the document has an id and a description, examples are valid | ✅ Done (`e80a905`): `.meta` (id, description, examples) on the contract schemas the routes use; `OrderPageDto`; `limit`/`id` with `x-minimum`/`x-maximum`/`x-default` (Zod drops `default` and `examples` from the input JSON of a transform); `openApiSchemaGaps`, `openApiExampleFailures`.                                                                                                                                   |
| O3  | public-api: `routes/operations` + coverage test + response and request guard + `code-structure`                                                                                                       | ✅ Done (`13ae081`), see the notes.                                                                                                                                                                                                                                                                                                                                                                                              |
| O4  | private-api: the same                                                                                                                                                                                 | ✅ Done (`dcf89bf`, `c88a66f`): private-api `routes/operations` (`/ready` open, the rest under `apiKeyAuth`, 401 with `WWW-Authenticate: ApiKey header="x-api-key"`), coverage, the guard in `buildTestApp` and in `auth/require-api-key`. Follow-ups: typed problem codes (`7628751`), review fixes (`c15083e`).                                                                                                                |
| O5  | `docs-routes`: in public-api, Swagger UI on `/docs` and JSON on `/openapi.json`; in private-api, only `/openapi.json` behind `x-api-key`                                                              | ✅ Done (`e5a35b2`, `268b364`): `platform/http/openapi/docs-routes` (`/openapi.json` always, Swagger UI on `/docs` with `ui`, a CSP with same-origin scripts and connections only) and `openapi/document-file`. `apps/<api>/openapi.json` committed, `pnpm openapi:update`, a test keeps it equal to the generated and the served document. Images built and run read-only; `/docs` renders in a browser with no console errors. |
| O6  | README and the rule "new route = new operation" in `code-structure`                                                                                                                                   | ✅ Done (`1913f6d`, `268b364`): README section "API documentation (OpenAPI)", where the docs are served in both apps' docs and READMEs, the rule in `code-structure`.                                                                                                                                                                                                                                                            |

## User decisions (2026-12-12)

1. Option B: the document is built from the schemas, validation does not change. The user did not object; the choice follows the recommendation.
2. UI: **Swagger UI** (`@fastify/swagger` in `static` mode + `@fastify/swagger-ui`).
3. Access:
   - public-api: `/docs` and `/openapi.json` are open;
   - private-api: **JSON only** on `/openapi.json`, behind the same `x-api-key` hook, no UI.
4. **`openapi.json` is committed**, together with a `pnpm openapi:update` script and a test that the file is up to date.
5. Default decisions, which the user can change:
   - `id` and `limit` are described as they are on the wire: a string with a pattern, with the numeric bounds and default given in `description` and in `x-` fields;
   - `info.version` is taken from the app's `package.json`;
   - `/health` is not documented: it is infrastructure, and it is among the exceptions in the coverage test;
   - Redocly lint is not added; `@readme/openapi-parser` and our guard tests are enough.

## Notes along the way

- O2: `format: date-time` no longer has a regex, and with it the "Z only" constraint is gone. So `IsoDateTime` gets the description "UTC, ends in Z". The response guard in O3 cannot rely on `format` to catch a time with an offset.
- O3, decisions:
  - `/ready` is documented (200/503 `ReadinessResponse`, `security: []`): it is a probe with a contract. `/health` is not documented; it is excluded from coverage and from the guard (`LIVENESS_ROUTES`).
  - `x-request-id`: an optional request header and a required header of every response (`withRequestId`). The operation's headers object is new, but its fields are the same instances as in `parseRequest`.
  - 503 `SERVICE_UNAVAILABLE` with a required `Retry-After` on every operation that reaches the database (`serverProblemResponses`); bearer operations have a required `WWW-Authenticate` on 401.
  - The guard found a mismatch: `password` had `maxLength: 128` in the input JSON, while the bound is counted after NFC normalization. The password is now a pipe, with its bounds (UTF-16 code units) in `x-minLength`/`x-maxLength`.
  - The guard also flags undocumented query parameters on a 2xx. Request headers are not checked, since clients and proxies send many the API never reads; response headers are checked (see the follow-ups after O4).
  - Framework errors (`frameworkErrors`: an undecodable URL → 400 `BAD_REQUEST`, a parameter over `maxParamLength` → 414 `URI_TOO_LONG`) are answered before any hook, so the guard never sees them. Their codes are in `PATH_PARAMETER_PROBLEMS` and pinned by `problem-responses/tests/framework-errors` against a real app.
  - Tests that register their own routes (`/__test/*`) pass them to `buildTestApp({ testRoutes })`.
  - Deliberate guard exceptions: `server.test.ts` (child processes); in `seams/catalog-cache` the public app is built through `@orders/public-api/app`, which does not export its document, so only the private app there is guarded. (Superseded 2026-12-13: the seam is gone; `routes/products/tests/cache-contract.test.ts` asserts the Redis state a private-api write leaves without building public-api; `@orders/public-api` has no `exports` any more.)
- O4, decisions:
  - private-api: `/ready` is open (`security: []`), the rest is under `apiKeyAuth`; the 401 has a required `WWW-Authenticate: ApiKey header="x-api-key"`, checked against the spec literal `EXPECTED_API_KEY_CHALLENGE`.
  - `auth/require-api-key` attaches the guard; its own routes are test routes; `/ready` and the 404 answers there are checked against the document.
  - Problem codes are typed: `ProblemCodesByStatus` takes only `PROBLEM_CODE` values, so a typo in an operation fails tsc.
- Review follow-ups after O4 (decisions):
  - Routes are collected by an `onRoute` hook that `createHttpApp` installs before any route (`PublicAppDeps.onRoute` and `PrivateAppDeps.onRoute`, `buildTestApp().routes`), so the coverage test and the 401/503 sweeps also see routes added directly on the root. Fastify runs no `onRoute` hook for the `/prefix/` twin of a prefixed `'/'` route (`GET /docs/`), so that one has its own request test.
  - The guard also flags:
    - undocumented response headers, on documented and unrouted answers; only `TRANSPORT_HEADERS` (`connection`, `content-type`), derived from a `createHttpApp` app, may go undocumented, and `content-type` only beside documented content;
    - a problem+json body without `code` where the status lists codes;
    - a 2xx that accepted no required body.
  - The guard refuses an `undocumentedRoutes` entry that is documented, and a test route outside `/__test` or documented. Test-only routes live under `/__test` (private `/guarded` became `/__test/guarded`).
  - `serverProblemResponses` refuses caller 500/503 codes or headers; `withRequestId` refuses an operation that declares `x-request-id` in any letter case.
- O5, decisions:
  - `@fastify/swagger` types a static document as mutable OpenAPI 3.0, so it gets a stub, and the UI's `/docs/json` returns our document through `transformSpecification`. `/openapi.json` is our own route.
  - The routes `docsRoutes` registers are pinned against a real app in `docsRouteKeys`. They are left out of the document and out of the 503 sweep (they never touch the database); in private-api they are inside the key sweep.
  - `documentFileDrift` lives in `@orders/core/testing`; only tests use it. A version bump in an app's `package.json` changes `info.version`, so it also needs `pnpm openapi:update`.
  - Docker: no Dockerfile change. `@fastify/swagger` and `@fastify/swagger-ui` are production dependencies of `@orders/core`, and each app's `package.json` is in the image at the path `packageVersion` reads. Checked: both images built and run with `--read-only --cap-drop ALL`; the served `/openapi.json` equals the committed file; private-api answers 401 without the key and 200 with it; `/docs` renders in a browser with no CSP errors.
