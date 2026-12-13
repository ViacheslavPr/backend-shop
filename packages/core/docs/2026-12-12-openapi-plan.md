# OpenAPI (Swagger) for public-api and private-api: plan, revision 2

Status: revision 3. The review of the first revision gave the verdict PLAN OK WITH CHANGES, and the changes have been made. The user's decisions are accepted and collected at the end of the document.

## Goal
- Each API gets its own OpenAPI 3.1 document and an interactive UI.
- Schemas in the document come from **the same Zod instances** that the routes pass to `parseRequest`. The document only describes the API and validates nothing.
- Tests fail if the document drifts from the real behaviour: a new route appears, or a status, body or header changes.

## Facts (checked in the code and by review scripts)
- Validation. Routes do not set a Fastify `schema`; each handler calls `parseRequest(Schema, request.*)` itself.
- Sources of request schemas:
  - **from core**: `StrictIdParam`, `StrictPageQuery` (`platform/http/request/request-schemas/`; regex → `transform(Number)` → pipe);
  - **from apps**: `IdempotencyKeyHeader` (public), `StatusPageQuery` (private);
  - **from contracts**: `CreateOrderRequest`, auth requests, response DTOs.

  The routes do not use the contract schemas `IdParam`/`PageQuery` with `z.coerce`, so they do not end up in the document.
- Authentication:
  - public-api: Bearer, only on `/orders*`; `/auth/*` and `/products*` are open. The 401 response contains `WWW-Authenticate: Bearer`.
  - private-api: the `x-api-key` header, an `onRequest` hook on the whole scope; the 401 response has no `WWW-Authenticate`.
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

  Solution: an explicit `.meta({ format, maximum, default, description })` on these schemas, plus a test that pins the **exact** JSON of each request schema.
- When generating through the registry, each component gets `$schema` and `$id: "#/components/schemas/X"`. This is invalid, and the generator strips them.
- The same `meta.id` on two different schemas does not raise an error. The generator fails on its own if one id maps to two different JSON shapes. If a schema's input and output differ, they are two different schemas: `X` and `XInput`.
- Path, query and header objects are expanded into separate `parameters`.
- `z.int()` produces bounds of ±2^53, and each `IsoDateTime` repeats a regex about 300 characters long. An `override` removes the regex when `format: date-time` is set.

## Diagrams

### 1. One source: the same Zod schemas validate the request and describe the document
```
              @orders/contracts            core request-schemas         apps request-schemas
              CreateOrderRequest, DTO      StrictIdParam, PageQuery     IdempotencyKeyHeader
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
    └── docs-routes/                 /openapi.json (+ Swagger UI as an option)
apps/<api>/src/
├── routes/operations/               description of this API's operations
└── testing/openapi-guard/           attachOpenApiGuard(app, document)
apps/<api>/openapi.json              the committed document
```

## Dependencies (versions checked with `npm view`, installed only with consent)
| Package | Version | Module type | Purpose |
|---|---|---|---|
| `@fastify/swagger` | 9.10.0 | CJS | `static` mode: serves our ready-made document, does not touch the routes |
| `@fastify/swagger-ui` | 6.1.5 | CJS | Swagger UI (the user's choice) |
| `@hyperjump/json-schema` (dev) | 1.18.1 | ESM, `openapi-3-1` dialect | the response guard checks the body against the JSON Schema from the document |
| `@readme/openapi-parser` (dev) | 12.0.0 | ESM | structural validity of the document |
| `@redocly/cli` (dev, optional) | 2.91.0 | ESM | best-practice lint |

## Architecture (per `code-structure`: each unit is a folder with `index.ts` and `index.test.ts`)
```
packages/core/src/platform/http/
  openapi/build-document/       operations → OpenAPI 3.1: toJSONSchema, $defs → components, stripping $schema/$id, parameters, id conflict check
  openapi/problem-responses/    standard problem+json responses and codes by status
  openapi/docs-routes/          plugin: JSON route always, Swagger UI as an option (public yes, private no)
  types.ts                      OperationSpec, ResponseSpec, ApiDocumentInfo (per typescript-rules: top-level types.ts)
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
4. **Requests.** If the response is 2xx, the request itself must pass the documented parameters, headers and body. This catches a route that accepts undocumented input.
5. **Tests that bypass `build-test-app`.**
   - `seams/catalog-cache` and `auth/require-api-key` attach the guard through `attachOpenApiGuard`.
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
| # | What |
|---|---|
| O0 | User decisions and installing dependencies |
| O1 | `platform/http/openapi/build-document` and `problem-responses`, types. Exact JSON snapshots in tests (inline `toEqual`), id conflict check, parameters, validity |
| O1 ✅ | Done: generator, problem-responses, guards (id on a parameters object, duplicate method+path, recursion without an id, `$id`/`$defs` fields, date-time without regex). Review APPROVE. |
| O2 | `.meta` on the schemas actually in use: core request-schemas, app request-schemas, request and response contracts. Test: every schema in the document has an id and a description, examples are valid |
| O3 | public-api: `routes/operations` + coverage test + response and request guard + `code-structure` |
| O4 | private-api: the same |
| O5 | `docs-routes`: in public-api, Swagger UI on `/docs` and JSON on `/openapi.json`; in private-api, only `/openapi.json` behind `x-api-key` |
| O6 | README and the rule "new route = new operation" in `code-structure` |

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
