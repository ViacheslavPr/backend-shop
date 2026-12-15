# private-api: how it works

A step-by-step walk through every flow in `apps/private-api`, to read together with a colleague.
The system as a whole (outbox, worker, cache race, state machine) is in
[the system walkthrough](../../../packages/core/docs/system-walkthrough.md). This page does not
repeat it; it zooms in on this one app. Every statement was checked against the code. Paths are
relative to the repo root. Two
exceptions: inside diagrams, `modules/…` means `packages/core/src/modules/…`; the first table of
section 6 states its own bases. Limits are named by their constant in `@orders/contracts`, with the value in
brackets.

---

## 1. What this app is

private-api is the **back office**. Internal tools call it with a shared API key. It owns the
operator-only actions: creating products, changing prices, reading any user's orders and moving
orders through their statuses. It has no users, no JWT and no product reads.

```
  Back-office tools                            Shop users
        │ HTTPS, x-api-key                             │ HTTPS, Bearer JWT
        ▼                                              ▼
 ┌────────────────────────────┐              ┌─────────────────────┐
 │ apps/private-api  :3001    │              │ apps/public-api     │
 │ POST  /products            │              │ GET /products(/:id) │
 │ PATCH /products/:id/price  │              │ my orders, auth     │
 │ GET   /orders?status=      │              └──┬───────────────┬──┘
 │ GET   /orders/:id(/history)│                 │ read-through  │ SQL: cache misses,
 │ POST  /orders/:id/status   │                 │ cache         │ orders, auth
 └──────┬──────────────┬──────┘                 │               │
        │ SQL          │ invalidate catalog keys│               │
        │              ▼                        ▼               │
        │        ┌──────────────────────────────────────┐       │
        │        │ Redis: catalog cache                 │       │
        │        │ (the worker invalidates it again on  │       │
        │        │  product.created, price_changed)     │       │
        │        └──────────────────────────────────────┘       │
        ▼                                                       ▼
 ┌──────────────────────────────────────────────────────────────────┐
 │ PostgreSQL                                                       │
 └──────────────────────────────────────────────────────────────────┘
```

How it differs from public-api:

|              | public-api                     | private-api                                                   |
| ------------ | ------------------------------ | ------------------------------------------------------------- |
| Caller       | shop users                     | internal tools                                                |
| Auth         | Bearer JWT per user            | one shared key in `x-api-key`, on every business route        |
| Orders       | only the caller's own          | every user's                                                  |
| Products     | reads, through the Redis cache | writes only; it never reads the cache, it only invalidates it |
| Order status | read only                      | the only place that changes it                                |

There is **no `GET /products` or `GET /products/:id` in this app.** Those routes live in
`apps/public-api/src/routes/products/index.ts`. Here they answer `404 ROUTE_NOT_FOUND`, with or
without a key (see section 4.1). Each GET also answers HEAD (Fastify default), behind the same
key.

---

## 2. Startup and shutdown

### Environment (`apps/private-api/src/config/index.ts`)

`pnpm start` runs `node --env-file-if-exists=.env src/server.ts`; `pnpm dev` adds `--watch`. A
local `.env` is loaded when present. `loadConfig` validates `process.env` with Zod
(`baseEnvShape(3001)` from core plus three app variables):

| Variable              | Rule                                                                                      | Default                    |
| --------------------- | ----------------------------------------------------------------------------------------- | -------------------------- |
| `PORT`                | digits only, 1 to 65535                                                                   | `3001`                     |
| `HOST`                | non-empty                                                                                 | `0.0.0.0`                  |
| `DATABASE_URL`        | non-empty                                                                                 | required                   |
| `REDIS_URL`           | a URL with protocol `redis` or `rediss`                                                   | required                   |
| `PRIVATE_API_KEY`     | at least 32 characters, printable ASCII `!`..`~` only (no spaces)                         | required                   |
| `LOG_LEVEL`           | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`; empty = unset               | `info` (set in the logger) |
| `SHUTDOWN_TIMEOUT_MS` | digits only, 1 to 600000                                                                  | `10000`                    |
| `TRUST_PROXY`         | proxy addresses, CIDR networks or `loopback`/`linklocal`/`uniquelocal`, comma-separated   | empty (none trusted)       |
| `RATE_LIMIT_MAX`      | digits only, 1 to 1000000; requests per minute per client IP                              | `300`                      |
| `SLOW_QUERY_MS`       | digits only, 0 to 60000; slower statements are logged at warn as `slow query`             | `200`                      |
| `SLOW_REDIS_MS`       | digits only, 0 to 60000; slower Redis commands are logged at warn as `slow redis command` | `50`                       |

**The API key.** Because every character must be in `\x21-\x7E`, one character is one byte, so
"32 characters" really means 32 bytes, and padding with spaces cannot fake length. The error
messages (`must be at least 32 bytes`, `must contain printable ASCII only`) never contain the
value. Every invalid variable is reported in one `ConfigError`; `loadConfigOrExit` prints it with
`console.error` (the logger does not exist yet, its level comes from the config) and exits 1.

### What `apps/private-api/src/server.ts` builds

```
 process.env
    │ loadConfigOrExit(() => loadConfig(process.env))   invalid → print, exit 1
    ▼
 createLogger({ service: 'private-api', level })    pino; redacts x-api-key, authorization
 createPrismaClient(databaseUrl, { slowQueries: { log, thresholdMs: slowQueryMs } })
                                                    Postgres via @prisma/adapter-pg, 3 s connect timeout
 observeSlowRedisCommands({ log, thresholdMs: slowRedisMs })   warn per slow Redis command
 createRedisClient(redisUrl, logger)                fail-fast ioredis (see section 5)
    │
    ▼
 buildApp({ prisma, redis, logger, apiKey,          Fastify app + guarded routes
           rateLimit, trustProxy })
 buildShutdownDeps(app, { prisma, redis }, shutdownTimeoutMs)
 handleShutdownSignals(createShutdownHandler(deps)) on SIGTERM and SIGINT
    │
    ▼
 listenOrExit(app, deps, { port, host })
    ├─ ok    → serving
    └─ fails → log "failed to start server", disconnect Redis, then Prisma
               (each failure logged on its own, Prisma even if Redis threw), exit 1
```

`server.ts` does not ping Postgres or Redis before listening. An unreachable Redis does not stop
the start: `apps/private-api/src/server.test.ts` starts the process with Redis on a closed port, gets `/health` 200 and
exits 0 on SIGTERM. `GET /health` (liveness) is static: it touches neither the database nor Redis and always answers
`{ "status": "ok" }`, so a database outage never makes an orchestrator restart the process.
`GET /ready` (readiness, also outside the key guard) asks both on every request, concurrently: PostgreSQL with
`SELECT 1` (`pingDatabase`, `packages/core/src/platform/db/ping-database`) and Redis with `PING` (`pingCache`,
`packages/core/src/platform/cache/ping-cache`). Each ping has its own timeout (`DATABASE_PING_TIMEOUT_MS`,
`CACHE_PING_TIMEOUT_MS`), so a host that accepts the connection and never answers cannot hold the probe. The database
ping also carries a server-side statement timeout of the same `DATABASE_PING_TIMEOUT_MS`
(`set_config('statement_timeout', …, true)` in the ping's own transaction,
`packages/core/src/platform/db/query-with-statement-timeout`), so even a stalled connection is released: PostgreSQL
cancels the statement (57014) and the connection goes back to the pool without the setting, which ends with the
transaction.

Every other query has a server-side limit too: each connection the app opens starts with `statement_timeout` =
`DATABASE_STATEMENT_TIMEOUT_MS` (4 s, sent by `createPrismaClient` in the connection's startup packet). A statement that
runs, or waits for a lock, longer is canceled by PostgreSQL (57014), its transaction rolls back, and the request
answers 503 `SERVICE_UNAVAILABLE` with `Retry-After: 1` (see "The error handler"). It is strictly below
`DATABASE_TRANSACTION_TIMEOUT_MS` (5 s), the interactive-transaction timeout `createPrismaClient` gives every
`$transaction` that sets none, and `createPrismaClient` refuses a pair that is not. The order matters because Prisma
7.10 does not abort a query in flight when its transaction expires: were the statement timeout the longer one, a lock
released between the two would let the statement through on an expired transaction, whose commit fails with P2028,
a 500. Both are shorter than `HTTP_SHUTDOWN_TIMEOUT_MS` (10 s).

The ratio is tested end to end at a scaled-down pair
(`TEST_SCALED_STATEMENT_TIMEOUT_MS` 1 s, `TEST_SCALED_TRANSACTION_TIMEOUT_MS` 1.25 s, the lock held past both). The ping's `set_config` still
overrides it for its own transaction only. A connection to an unreachable host is released by the client's connect timeout
(`DATABASE_CONNECT_TIMEOUT_MS`, 3 s, `packages/core/src/platform/db/create-prisma-client`), so repeated probes against
such a host never fill the pool. The same 3 s also bound the wait for a free pool slot: in production, when all 10
connections are busy, a plain query fails after 3 s instead of queueing, and the API answers 503 `SERVICE_UNAVAILABLE`
with `Retry-After: 1`, like any other unavailable-database error (see "Error handler").
Concurrent probes share one check (`singleFlight`, `packages/core/src/shared/single-flight`): a request that arrives
while a check is in flight awaits that check's answer, so there is one `SELECT 1` and one `PING` at a time however many
probes come in, and a flood of unauthenticated `/ready` requests against a slow database takes one pool connection per
check, not one per request. A shared check may have started shortly before a request arrived, but a request never
gets the result of a check that settled before it arrived: nothing is cached, and the first probe after a check
settles starts a fresh one.
The database is required, Redis only reported:

```
 200 { "status": "ready",     "checks": { "database": "up",   "cache": "up" | "down" } }
 503 { "status": "not_ready", "checks": { "database": "down", "cache": "up" | "down" } }
```

Both are `application/json` (not a problem), with the shape `ReadinessResponse` from `@orders/contracts`.
In the run with Redis on a closed port, `server.test.ts` also gets `/ready` 200 with `cache: "down"`.

### Graceful shutdown (`packages/core/src/platform/process/lifecycle`)

```
 first SIGTERM/SIGINT
   │ log "shutting down"
   │ start timer (SHUTDOWN_TIMEOUT_MS, unref'd) ── fires first? → "forcing exit…", exit 1
   ▼
 app.close()              stop accepting requests, let in-flight ones finish
   ▼
 disconnectCache          redis.disconnect(), synchronous: a cache has nothing to flush
 disconnectDatabase       prisma.$disconnect(), runs even if the cache step threw
   ▼
 exit 0 if all three steps succeeded, else exit 1 once (each failure is logged with { err },
 never thrown: "failed to close server" / "failed to disconnect cache" / "failed to disconnect database")

 second signal while shutting down → log "forcing exit…", exit 1 at once
```

Redis and Prisma are closed only after the app, so a request still in flight can finish its
transaction and its cache invalidation. Only the first of timeout, second signal and normal
completion exits (`createExitGuard`).

---

### Logs and the request id

Every line of a request carries `requestId` (the id echoed in `x-request-id`), written by any logger: the request id
`onRequest` hook runs the rest of the request inside `runWithLogContext({ requestId })`
(`packages/core/src/platform/logger/log-context`) and the logger's mixin adds the field. Fastify's own label is
`requestId` too, so `incoming request` and `request completed` carry it once. `POST /products`,
`PATCH /products/:id/price` and `POST /orders/:id/status` store it on their outbox events
(`outbox_events.request_id`), so the worker's lines for those events (`notification: order status changed`, a failed
or dead event) have the same id. At `debug`, `changeOrderStatus` and `updateProductPrice` write `operation started` /
`operation finished` (`order.status_change`, `product.price_change`) with `outcome` and `durationMs`. A statement
slower than `SLOW_QUERY_MS` logs `slow query` (SQL text only), a Redis command slower than `SLOW_REDIS_MS` logs
`slow redis command` (command name only), both at warn. `jq -c 'select(.requestId == "<id>")'` over the API and worker
logs shows one request end to end.
The request id hook is the first root `onRequest` hook (request id, then rate limit, then auth), so the `429
RATE_LIMITED` line and the fail-open warning carry the id too, and the limiter's counting script shows up in the
slow-command hook as one `eval` per counted request, without its key or the client IP.

## 3. Request pipeline

```
 bytes arrive ── headers + body not complete within HTTP_REQUEST_TIMEOUT_MS (30 s) ──►
                 408 Request Timeout from Node: no body, no x-request-id, connection closed
 request
   │ request-id     valid x-request-id ([A-Za-z0-9._-]{1,128}) kept, else a new UUID;
   │                echoed in the response header and on every log line (requestId)
   ▼
 URL Fastify cannot decode (e.g. /orders/%) ──► 400 BAD_REQUEST     (no key check)
 path parameter over maxParamLength ────────► 414 URI_TOO_LONG    (no key check)
   ▼
 route lookup ── no route for method+path ──► 404 ROUTE_NOT_FOUND    (no key needed)
   │ GET /health ─────────────────────────► 200 {status:"ok"}        (no key needed)
   │ GET /ready ──── DB + Redis pings ────► 200 ready | 503 not_ready (no key needed)
   ▼ any business route, and GET /openapi.json (counted like the others: it is behind the key)
 onRequest: rate limit  count the client IP in Redis ──► over RATE_LIMIT_MAX (300)/min: 429 RATE_LIMITED + Retry-After
                        (Redis down: served, one warning a minute)
   ▼
 onRequest: requireApiKey  ── bad/missing ──► 401 UNAUTHORIZED + www-authenticate: ApiKey header="x-api-key"
   ▼
 body parsing   text/plain → 415 UNSUPPORTED_MEDIA_TYPE, broken JSON → 400 BAD_REQUEST,
                over Fastify's body limit → 413 PAYLOAD_TOO_LARGE
   ▼
 handler: parseRequest(params) → parseRequest(body|query) → core service → mapper
   ▼
 200 / 201 JSON            anything thrown ─► error handler ─► application/problem+json
```

### The API-key guard

- **Where it applies.** `apps/private-api/src/app.ts` registers one plugin, `guardedRoutes`, that
  first adds the `onRequest` hook and then registers the product and order routes and `GET /openapi.json`
  inside the same scope. Every business route is therefore behind it. `/health`, `/ready` and the not-found handler are
  registered on the root app by `createHttpApp`, outside the scope, so they need no key.
  `apps/private-api/src/app.test.ts` checks the invariant: every registered route except `/health` and `/ready` answers
  401 with the `ApiKey` challenge without a key, and both probes answer 200 with no challenge. Each GET also
  answers HEAD (Fastify default), behind the same key.
- **The header.** `x-api-key` (the name is case-insensitive). The key in `Authorization: Bearer …`
  is refused. A repeated header is joined by Node into `"key, key"` and refused.
- **The compare** (`apps/private-api/src/auth/api-key/index.ts`). The configured key is hashed
  once, when the plugin is registered: `sha256(key)`. On each request the header value is checked:
  not a string or empty → refused; otherwise `timingSafeEqual(sha256(provided), expectedDigest)`.
  Both sides are always 32-byte digests, so `timingSafeEqual` never throws on a length mismatch
  and the time taken does not reveal the key's length or how many leading characters matched.
- **Order.** `onRequest` runs before body parsing and before the handler, so a request without a
  key that reaches a business route always gets 401, never 400, 404-from-the-service or 415.
  The exception comes earlier: a URL that Fastify cannot decode (e.g. `/orders/%`) fails before
  routing and gets 400 `BAD_REQUEST` without any key check (`frameworkErrors` in
  `packages/core/src/platform/http/app/create-http-app/index.ts`).
- **The 401** (from `UnauthorizedError('ApiKey header="x-api-key"')`; RFC 9110 §11.6.1 requires a 401 to carry a
  challenge, and this one names the scheme and the header that carries the key):

  ```
  HTTP/1.1 401   content-type: application/problem+json   x-request-id: req-401
  www-authenticate: ApiKey header="x-api-key"
  { "type": "about:blank", "title": "Unauthorized", "status": 401,
    "code": "UNAUTHORIZED", "detail": "Authentication required",
    "instance": "/orders/1", "requestId": "req-401" }
  ```

  The reason (missing, empty, wrong) is never told to the client. The refusal is logged at `info`
  with `code`, `status` and `requestId`; the key itself is redacted from logs
  (`req.headers["x-api-key"]` in `REDACT_PATHS`).

### Error handler (`packages/core/src/platform/http/errors`)

`classifyError` tries, in order:

| Thrown                                                                              | Response                                                                                                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `DomainError`                                                                       | status from `DOMAIN_ERROR_STATUS`, `code` = the error's code, `details` from the error                                    |
| `RequestValidationError` (from `parseRequest`)                                      | 400 `VALIDATION_FAILED`, `details.issues: [{ path, message }]`                                                            |
| `UnauthorizedError`                                                                 | 401 `UNAUTHORIZED`, `www-authenticate` set to the error's challenge (`ApiKey header="x-api-key"` here)                    |
| `RateLimitedError` (the rate limiter)                                               | 429 `RATE_LIMITED`, no `details` (`detail` "Rate limit exceeded"); `Retry-After` and `X-RateLimit-*` set by the limiter   |
| Fastify's own `FST_*` 4xx error                                                     | that status, `code` derived from the phrase (`UNSUPPORTED_MEDIA_TYPE`, `BAD_REQUEST`, …)                                  |
| the database is unavailable (`isDatabaseUnavailable`, `platform/db/db-unavailable`) | 503 `SERVICE_UNAVAILABLE`, `detail` "Database unavailable", header `Retry-After: 1`; the original error logged at `error` |
| anything else                                                                       | 500 `INTERNAL`, logged at `error`, never described to the client                                                          |

Every error body is `ProblemDetails` (`packages/contracts/src/shared/problem`):
`{ type, title, status, code, detail?, instance (path without query), requestId, details? }`.
A 500 has no `detail`. `CONCURRENT_MODIFICATION` and `INVALID_CURSOR` carry `details: {}`.
4xx are logged at `info`, 5xx at `error`; the error line of a statement timeout also carries
`dbFailure: 'statement_timeout'`, so an always-slow query stands out in the logs.

"Database unavailable" (F22) is a failure a retry may fix.

The list is complete: P1001 (refused connection, unknown
host), P1017 (connection reset), P1008 (socket timeout), P2037 (too many clients, 53300), Postgres errors of SQLSTATE
57P01 (backend terminated), 57P02 (crash shutdown), 57P03 (starting up) and 57014 unless it reads "canceling statement
due to user request" (that is a `pg_cancel_backend` cancel and stays 500; any other 57014, "canceling statement due to
statement timeout" or a text in another `lc_messages` locale, is taken for a timeout, so an unknown locale errs toward
503; the deploy notes require `lc_messages` C or `en_*`), reported as P2039 by a model query and P2010 by a raw query, a P2010 raw-query error wrapping any of those, P2028 "Unable to start a transaction in the given
time" (full pool), and the node-postgres errors the adapter passes through unconverted, as plain `Error`s with the
exact text ("timeout exceeded when trying to connect", "Connection terminated due to connection timeout", "Connection
terminated unexpectedly").

Constraint violations, P2025, an expired transaction (also P2028), other SQLSTATEs and
validation errors stay 500. The full list and the reason for `Retry-After: 1` are in
`apps/public-api/docs/how-it-works.md`, section 3. Every DB-backed route of this app answers 503 while PostgreSQL is
down (`app.test.ts`, invariant over the registered routes).

A 503 can hide a committed write: when the connection is lost after `COMMIT` reached the server, the outcome is
unknown. `POST /products` takes an optional `Idempotency-Key` (section 4.2): a client that sends one can retry
after such a 503 and gets the product the first attempt created; a client that sends none can still create the
product twice, as before. In public-api, `POST /orders` is protected by its `Idempotency-Key` and `POST /auth/register` answers
409 `EMAIL_TAKEN` on such a retry.

**Parsing rules shared by all routes.** `:id` is `StrictIdParam`: a canonical positive integer
string (`^[1-9][0-9]*$`) up to 2147483647, so `0`, `01`, `-1`, `abc` and `2147483648` all give
400 at path `["id"]`. The id is parsed before the body, so a bad id is reported alone. Request
schemas are plain `z.object`, so unknown body or query fields are dropped silently, not rejected.

**No body vs empty body.** A request with no body and no `content-type` reaches the handler with
an undefined body: 400 `VALIDATION_FAILED`. Malformed JSON, or an empty body sent with
`content-type: application/json`, is refused by Fastify's parser: 400 `BAD_REQUEST`.

**Common errors.** Every business route can also answer 503 `SERVICE_UNAVAILABLE` (database unavailable, with
`Retry-After: 1`) and 500 `INTERNAL`. The tables in section 4 list them once per route as "503 / 500". Every route but
`/health` and `/ready` can also answer 429 `RATE_LIMITED` (over `RATE_LIMIT_MAX` a minute per client IP, with
`Retry-After`; counted before the key check); the tables in section 4 do not repeat it. Any route,
`/health` and `/ready` included, answers `408 Request Timeout` when the headers and body do not arrive within
`HTTP_REQUEST_TIMEOUT_MS` (30 s): Node sends it before routing, with no body, and closes the connection. It is not in
`openapi.json`, as it carries no problem+json body.

---

## 4. Endpoints

The Writes lines leave out the rate-limit counter (`orders:rate-limit:<bucket>:<ip>`) that every limited request
increments.

Every endpoint below is also described in the OpenAPI 3.1 document of this app, served as JSON on
`GET /openapi.json` inside the guarded scope: it needs `x-api-key` like the API it describes and
answers 401 with the `ApiKey` challenge without it. There is no Swagger UI, since a browser would not
send the key. The committed copy is `apps/private-api/openapi.json` (`pnpm openapi:update`
regenerates it); the document is built in `src/routes/operations` from the Zod schemas the handlers
parse with.

### 4.1 `GET /products` and `GET /products/:id`: not in this app

`productRoutes` registers only `POST /products` and `PATCH /products/:id/price`. A `GET` to either
path finds no route and gets `404 ROUTE_NOT_FOUND` from the root not-found handler, with or
without a key: the not-found handler is on the root app, outside the guarded scope, so the key is never checked and
there is no `ApiKey` challenge. `apps/private-api/src/app.test.ts` pins it for `GET` and `HEAD` of `/products` and
`/products/<id of an existing product>`, with a valid key and without one (full problem body: `detail` "Route not
found", no `www-authenticate`). Product reads, and the read-through cache behind them, are
in public-api.

---

### 4.2 `POST /products`: create a product

**Input.** Header `x-api-key`; `content-type: application/json`; optional header `Idempotency-Key`
(`OptionalIdempotencyKeyHeader` in `apps/private-api/src/routes/request-schemas`: `IdempotencyKeyHeader.partial()` of
`@orders/contracts`, the one schema public-api's `POST /orders` uses too): when sent, 1 to
`MAX_IDEMPOTENCY_KEY_LENGTH` (200) printable ASCII characters (`0x21`-`0x7E`), the same rule as public-api's
`POST /orders`. It is optional so that back-office clients that never sent it keep the old behavior: without it every
request creates a product. Body `CreateProductRequest`:

| Field        | Rule                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | string, 1 to `MAX_PRODUCT_NAME_LENGTH` (200) UTF-16 code units (not trimmed), no C0 control character, DEL or lone surrogate (PostgreSQL `text` cannot store U+0000) |
| `priceMinor` | integer, 0 to `INT4_MAX` (2147483647) (price in minor units; 0 is allowed)                                                                                           |

**Flow.**

```
 POST /products {name, priceMinor}   [Idempotency-Key]
   │ guard (x-api-key)
   │ parseRequest(OptionalIdempotencyKeyHeader, headers)   -> 400 at ["idempotency-key"]
   │ parseRequest(CreateProductRequest, body)
   ▼
 createProduct (modules/catalog/services/catalog)
   │ ┌──────────────────────── one transaction ─────────────────────────┐
   │ │ with a key: product stored under it?                             │
   │ │   same request_hash → replay it (as it is now), write nothing    │
   │ │   other request_hash → 409 IDEMPOTENCY_CONFLICT                  │
   │ │ productRepository.create → INSERT INTO products                  │
   │ │   (+ idempotency_key, request_hash when keyed)                   │
   │ │ INSERT outbox_events product.created { productId } (Zod-checked) │
   │ └───────────────────────────────────────────────────── commit ─────┘
   │ unique violation on idempotency_key? (a parallel request won)
   │   → re-read the winner's product, same replay rule
   ▼
 invalidateProductList({ redis, log: request.log })        after the commit
   │ MULTI  SET orders:v1:products:generation <new UUID>
   │        DEL orders:v1:products:list
   │ EXEC   Redis error → warn "cache unavailable", op:"invalidate"; never thrown
   ▼
 201 ProductDto { id, name, priceMinor, createdAt, updatedAt }   (200 for a replay)

 later, apps/worker on product.created:
   invalidateProductListOrThrow(redis)   same MULTI; Redis error fails the event → retry
```

**Responses.**

| Status    | `code`                             | When                                                                                                                                                                                                                                                                 |
| --------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200       |                                    | replay: the same `Idempotency-Key` and the same body again; the product as it is now                                                                                                                                                                                 |
| 201       |                                    | created                                                                                                                                                                                                                                                              |
| 400       | `VALIDATION_FAILED`                | no body and no `content-type`; name empty / over 200 / missing / holding a control character or lone surrogate; price negative / over int4 / fractional / a string / missing; `Idempotency-Key` empty, over 200, or not printable ASCII (path `["idempotency-key"]`) |
| 400       | `BAD_REQUEST`                      | malformed JSON, or an empty body with `content-type: application/json`                                                                                                                                                                                               |
| 401       | `UNAUTHORIZED`                     | key missing or wrong (checked before the body)                                                                                                                                                                                                                       |
| 409       | `IDEMPOTENCY_CONFLICT`             | the `Idempotency-Key` was already used with another name or price                                                                                                                                                                                                    |
| 413       | `PAYLOAD_TOO_LARGE`                | body over Fastify's body limit                                                                                                                                                                                                                                       |
| 415       | `UNSUPPORTED_MEDIA_TYPE`           | `content-type: text/plain`                                                                                                                                                                                                                                           |
| 503 / 500 | `SERVICE_UNAVAILABLE` / `INTERNAL` | database unavailable (`Retry-After: 1`) / anything else, e.g. the outbox INSERT failed                                                                                                                                                                               |

**Idempotency.** `request_hash` is SHA-256 of JSON `{name, priceMinor}` (`computeProductRequestHash`,
`modules/catalog/entities/product-request-hash`). The key is unique across all products (`products_idempotency_key_key`):
private-api has one caller identity, so there is no user to scope it by. A CHECK keeps key and hash both set or both
NULL. Two identical requests at once create one product and one `product.created`: the loser's INSERT fails on the
unique index and it replays the winner's product (200). A replay invalidates the list again, which is harmless.
Pinned by `routes/products/tests/idempotency.test.ts` and `modules/catalog/services/catalog/tests/idempotency.test.ts`.

**Writes.** One `products` row and one `outbox_events` row `product.created` `{ productId }`
(version 1, `processed_at` null), committed together: if the outbox INSERT fails, the product is
rolled back too and the request answers 500. Redis: new generation token, list key deleted;
per-product keys are left alone (a new product has none). On 400/401/409/413/415 and on a replay nothing is
written to PostgreSQL.

**Why.** Only the list needs dropping: a missing product is never cached, so no
`orders:v1:products:<id>` can exist for a brand-new id. As with a price change, the invalidation
happens twice: the API's attempt makes the product visible at once, and the worker repeats it
from `product.created` with the throwing variant, so a create made while Redis was down is retried
until Redis is back (or attempts run out). Until then public `GET /products` can miss the new
product for at most the list TTL (`CATALOG_TTL_SECONDS` = 60). Deploy order for this event:
migration (the `outbox_events_type_check` CHECK accepts `product.created`) → worker (knows the
type) → private-api (writes it).

---

### 4.3 `PATCH /products/:id/price`: change a price

**Input.** Header `x-api-key`. Param `id` (`StrictIdParam`). Body `UpdateProductPriceRequest`:
`priceMinor`, integer 0 to `INT4_MAX` (2147483647).

**Flow.**

```
 PATCH /products/:id/price {priceMinor}
   │ guard → parse id → parse body
   ▼
 updateProductPrice (modules/catalog/services/catalog)
   │ ┌──────────────────────────── one transaction ─────────────────────────────┐
   │ │ SELECT id FROM products WHERE id = $id FOR NO KEY UPDATE   (row lock)    │
   │ │ findById                     null → NotFoundError('product') → 404       │
   │ │ same price as now?  yes → return the row unchanged (no UPDATE, no event) │
   │ │ UPDATE products SET price_minor (updated_at moves)                       │
   │ │ INSERT outbox_events product.price_changed                               │
   │ │        { productId, oldPriceMinor, newPriceMinor }  (validated by Zod)   │
   │ └───────────────────────────────────────────────────────────── commit ─────┘
   ▼
 invalidateProduct({ redis, log }, id)          runs for both "changed" and "same price"
   │ MULTI  SET generation <new UUID>
   │        DEL orders:v1:products:<id>, orders:v1:products:list
   │ EXEC   Redis error → warn op:"invalidate", request still succeeds
   ▼
 200 ProductDto (the row after the change, or the untouched row)

 later, apps/worker on product.price_changed:
   invalidateProductOrThrow(redis, id)   same MULTI; Redis error fails the event → retry
```

**Responses.**

| Status    | `code`                                        | When                                                                                                        |
| --------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 200       |                                               | price changed, or the price was already that value                                                          |
| 400       | `VALIDATION_FAILED`                           | bad `id` (path `["id"]`); bad / missing `priceMinor` (path `["priceMinor"]`); no body and no `content-type` |
| 400       | `BAD_REQUEST`                                 | malformed JSON, or an empty body with `content-type: application/json`                                      |
| 401       | `UNAUTHORIZED`                                | key missing or wrong                                                                                        |
| 404       | `NOT_FOUND`, `details: { entity: "product" }` | no product with that id; nothing is invalidated                                                             |
| 414       | `URI_TOO_LONG`                                | `id` over Fastify's `maxParamLength` (before the key check)                                                 |
| 413       | `PAYLOAD_TOO_LARGE`                           | body over Fastify's body limit                                                                              |
| 415       | `UNSUPPORTED_MEDIA_TYPE`                      | `content-type: text/plain`                                                                                  |
| 503 / 500 | `SERVICE_UNAVAILABLE` / `INTERNAL`            | database unavailable (`Retry-After: 1`) / anything else                                                     |

**Writes.** On a real change: `products.price_minor` and `updated_at`, one `outbox_events` row
`product.price_changed` (version 1, `processed_at` null). On the same price: nothing in Postgres.
Redis in both 200 cases: new generation token, `orders:v1:products:<id>` and
`orders:v1:products:list` deleted; other products' keys stay. On 400/401/404 Redis is untouched.

**Why it works this way.**

- **The lock.** Two concurrent price changes of one product must run one after the other, so that
  each event's `oldPriceMinor` equals the previous event's `newPriceMinor` (the route test fires
  two PATCHes at once and checks the chain). `FOR NO KEY UPDATE` is chosen because it does not
  conflict with the `FOR KEY SHARE` lock that the `order_items` foreign-key check takes, so placing
  an order on that product is not blocked by a price change.
- **The unchanged price.** The service skips the UPDATE so `updated_at` does not move and no event
  is written. The route still invalidates: "cheaper than a branch, and harmless" (route comment).
- **Invalidating twice.** The API invalidates right after the commit, so the change is visible in
  public-api at once. The two apps share only the Redis contract of section 5:
  `apps/private-api/src/routes/products/tests/cache-contract.test.ts` asserts the state a write leaves, and
  public-api's `routes/products/tests/cache-contract.test.ts` asserts its reads from that state. The
  API's attempt only logs on failure, so the worker repeats it from the outbox event with the throwing
  variant: if Redis was down, the event is retried until it succeeds or runs out of attempts. For
  an unchanged price there is no event, so only the API's invalidation happens.
- **Why invalidation runs after the transaction.** It is called only once the service has
  returned, i.e. after the commit. Invalidating earlier would let a public reader re-cache the old
  price from Postgres before the new one is committed, and a failed write never invalidates.

---

### 4.4 `GET /orders?status=`: every user's orders in one status

**Input.** Header `x-api-key`. Query `StatusPageQuery`:

| Param    | Rule                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------- |
| `status` | required; exactly `CREATED`, `CONFIRMED` or `SHIPPED` (case-sensitive, not repeated)                                |
| `limit`  | canonical integer 1 to `MAX_PAGE_LIMIT` (100) (`05`, `1e1`, `0`, `101` rejected); default `DEFAULT_PAGE_LIMIT` (20) |
| `cursor` | optional string, 1 to `MAX_CURSOR_LENGTH` (500) characters; the `nextCursor` of a previous page                     |

**Flow.**

```
 GET /orders?status=CREATED&limit=2&cursor=…
   │ guard → parseRequest(StatusPageQuery, query)
   ▼
 listOrdersByStatus → orderReadRepository.findPage({ status }, { limit, cursor })
   │ cursor? decodeCursor: base64url JSON {createdAt (µs, UTC), id}
   │         anything encodeCursor could not have produced → InvalidCursorError → 400
   │ SELECT … FROM orders o WHERE o.status = $status
   │          AND (o.created_at, o.id) < ($createdAt, $id)        (only with a cursor)
   │          ORDER BY created_at DESC, id DESC  LIMIT limit + 1
   │          total_minor = SUM(quantity × unit_price_minor) in SQL, as bigint
   │ SELECT order_items for those ids (sorted by productId)
   │ limit + 1 rows found? → nextCursor = position of the last row on the page
   ▼
 200 { items: OrderDto[], nextCursor: string | null }
```

**Responses.** 200 (a status with no orders gives `{ items: [], nextCursor: null }`);
400 `VALIDATION_FAILED` for a bad `status` / `limit` / `cursor` length;
400 `INVALID_CURSOR` for a cursor this API could not have issued (bad base64url or JSON, id
outside 1..2147483647, invalid timestamp); 401 `UNAUTHORIZED`; 503 `SERVICE_UNAVAILABLE` with
`Retry-After: 1` when the database is unavailable; 500 `INTERNAL` if an order total exceeds 2^53−1 (see below).

**Writes.** Nothing. No cache: every call reads Postgres.

**Why.** Keyset pagination on `(created_at DESC, id DESC)` is stable while new orders arrive, and
the `orders(status, created_at DESC, id DESC)` index serves it. The cursor is only a position, not
tied to a status: a cursor taken from a `CREATED` page works with `status=SHIPPED` and returns
SHIPPED orders older than that position (the read test pins this). `totalMinor` is summed in SQL
as a bigint; a total above 2^53−1 throws `RangeError` (`toSafeTotalMinor` in
`packages/core/src/modules/orders/repositories/order-read/index.ts`), which becomes 500
`INTERNAL`.

---

### 4.5 `GET /orders/:id`: any user's order

**Input.** Header `x-api-key`. Param `id` (`StrictIdParam`).

```
 GET /orders/:id
   │ guard → parse id
   ▼
 getOrderById → orderReadRepository.findById  (list query, LIMIT 1, no user filter)
   │ null → NotFoundError('order')
   ▼
 200 OrderDto { id, userId, status, createdAt,
                items[{productId, quantity, unitPriceMinor}], totalMinor }
```

**Responses.** 200; 400 `VALIDATION_FAILED` (bad id); 401; 404 `NOT_FOUND` with
`details: { entity: "order" }`; 414 `URI_TOO_LONG` (`id` over `maxParamLength`); 503 / 500 as in section 3.

It also answers 500 `INTERNAL` if the total exceeds 2^53−1: `totalMinor` is a bigint summed in SQL, and the
repository throws `RangeError` rather than lose precision.

**Writes.** Nothing. Not cached.

**Why.** Unlike public-api's `getOrder`, there is no owner check: the back office sees every
order. Prices come from `order_items.unit_price_minor`, frozen when the order was placed, so a
later price change does not alter the order (tested).

---

### 4.6 `GET /orders/:id/history`: status history of any order

**Input.** Header `x-api-key`. Param `id` (`StrictIdParam`).

```
 GET /orders/:id/history
   │ guard → parse id
   ▼
 getOrderStatusHistoryById
   │ orderRepository.exists(id)      false → NotFoundError('order') → 404
   │ orderStatusRepository.findHistory(id)   ORDER BY changed_at, id
   ▼
 200 [ { fromStatus: null, toStatus: "CREATED", changedAt },
       { fromStatus: "CREATED", toStatus: "CONFIRMED", changedAt }, … ]
```

**Responses.** 200; 400 `VALIDATION_FAILED`; 401; 404 `NOT_FOUND` `{ entity: "order" }`; 414 `URI_TOO_LONG` (`id` over
`maxParamLength`); 503 / 500 as in section 3.

**Writes.** Nothing. Not cached.

**Why.** The existence check is separate so a missing order is 404, not an empty list. The first
entry always has `fromStatus: null`: it is written with the order itself.

---

### 4.7 `POST /orders/:id/status`: move an order along the state machine

**Input.** Header `x-api-key`. Param `id` (`StrictIdParam`). Body `ChangeOrderStatusRequest`:
`{ "toStatus": "CONFIRMED" | "SHIPPED" | "CREATED" }` (the field is `toStatus`).

**Flow.**

```
 POST /orders/:id/status {toStatus}
   │ guard → parse id → parse body
   ▼
 changeOrderStatus (modules/orders/services/order-status)
   │ ┌──────────────────────────── one transaction ─────────────────────────────┐
   │ │ findCurrentStatus(id)  plain read, no lock   null → 404                  │
   │ │ assertTransitionAllowed(current, toStatus)   not allowed → 409           │
   │ │       CREATED → CONFIRMED → SHIPPED (final)    INVALID_STATUS_TRANSITION │
   │ │ UPDATE orders SET status = toStatus  (updated_at moves)                  │
   │ │   WHERE id = $id AND status = <current>                                  │
   │ │   0 rows? re-check: order exists → 409 CONCURRENT_MODIFICATION           │
   │ │                     order gone   → 404 NOT_FOUND                         │
   │ │ INSERT order_status_history (current → toStatus)                         │
   │ │ INSERT outbox_events order.status_changed                                │
   │ │        { orderId, userId, fromStatus, toStatus }                         │
   │ │ re-read the order                                                        │
   │ └───────────────────────────────────────────────────────────── commit ─────┘
   ▼
 200 OrderDto with the new status          (no cache step: orders are never cached)
```

**Responses.**

| Status    | `code`                                     | When                                                                                                                                                                    |
| --------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200       |                                            | the move is allowed and won                                                                                                                                             |
| 400       | `VALIDATION_FAILED`                        | bad id (path `["id"]`); `toStatus` missing, null, lowercase, unknown or not a string (path `["toStatus"]`); no body and no `content-type`, or an array body (path `[]`) |
| 400       | `BAD_REQUEST`                              | malformed JSON, or an empty body with `content-type: application/json`                                                                                                  |
| 401       | `UNAUTHORIZED`                             | key missing or wrong (before any validation)                                                                                                                            |
| 404       | `NOT_FOUND` `{ entity: "order" }`          | no such order                                                                                                                                                           |
| 409       | `INVALID_STATUS_TRANSITION` `{ from, to }` | any move not in `ALLOWED_TRANSITIONS`, including to the same status and anything from `SHIPPED`                                                                         |
| 409       | `CONCURRENT_MODIFICATION`                  | another request changed the status between this request's read and its UPDATE                                                                                           |
| 414       | `URI_TOO_LONG`                             | `id` over Fastify's `maxParamLength` (before the key check)                                                                                                             |
| 503 / 500 | `SERVICE_UNAVAILABLE` / `INTERNAL`         | database unavailable (`Retry-After: 1`) / anything else                                                                                                                 |

**Writes.** On 200: `orders.status` and `updated_at`, one `order_status_history` row, one
`outbox_events` row `order.status_changed` (the worker only logs a notification for it). On any
error: nothing (all in one rolled-back transaction). Redis: nothing.

The `updated_at` move comes from Prisma's `@updatedAt` on `updateMany`; pinned in
`packages/core/src/modules/orders/services/order-status/index.test.ts`: the moved order's `updated_at` falls inside
the call, another order's stays, and a forbidden move leaves both.

**Why it works this way.**

- **The state machine** is data: `ALLOWED_TRANSITIONS` in
  `packages/core/src/modules/orders/entities/order-status`. There is no cancel and no way back.
- **No lock on the read.** A forbidden move is rejected without waiting for another writer's row
  lock. Correctness comes from the UPDATE's `WHERE status = <what we read>` instead.
- **Concurrent confirm.** Two CONFIRM requests for one CREATED order: exactly one wins, and the
  DB ends with one history row and one event. The loser's code depends on timing. If it read
  `CREATED` before the winner committed, its UPDATE matches 0 rows and it gets
  `CONCURRENT_MODIFICATION`. If it read after the commit, it sees `CONFIRMED` and gets
  `INVALID_STATUS_TRANSITION`. Both are 409; the route test accepts either code.
- **Status, history and event in one transaction**, so the history always mirrors the status and
  the event exists exactly when the change committed.

---

## 5. Cache invalidation from this app

private-api never reads the cache. It only invalidates catalog entries that public-api fills.

**Keys** (`packages/core/src/modules/catalog/cache/catalog-keys`):

| Key                               | Holds                                                       | Dropped by                                                                           |
| --------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `orders:v1:products:list`         | public `GET /products` body                                 | POST /products, PATCH price; worker on `product.created` and `product.price_changed` |
| `orders:v1:products:<id>`         | public `GET /products/:id` body                             | PATCH price of that id; worker on `product.price_changed`                            |
| `orders:v1:products:generation`   | a random UUID                                               | replaced on every invalidation                                                       |
| `orders:rate-limit:<bucket>:<ip>` | a request count of this app's rate limit, not a cache entry | expires 60 s after the window's first request                                        |

Entries are written by public-api with a 60-second TTL. `v1` is bumped when `ProductDto` changes.

**The generation token.** Every invalidation is one `MULTI` / `EXEC`: `SET generation <randomUUID>`
and `DEL <keys>`. A public-api read-through remembers the generation it saw before loading from
Postgres and stores its result only if the generation is still the same (a Lua compare-and-set).
So a reader that loaded the old price before the PATCH cannot write it back after the PATCH's
invalidation. A random UUID, unlike a counter, cannot come back to an old value after a Redis
restart. The full race is drawn in section 6 of the system walkthrough.

**The contract with public-api.** These keys and the generation, as `@orders/core` names them
(`productKey`, `productListKey`, `CATALOG_GENERATION_KEY`), are all the two apps share; neither
imports the other (`.dependency-cruiser.cjs`, rule `apps-import-no-other-app`, tests included).
`src/routes/products/tests/cache-contract.test.ts` asserts the whole Redis state after `POST /products` and
`PATCH /products/:id/price`: the changed keys are gone, the rest is untouched and the generation is a
new token. public-api's `src/routes/products/tests/cache-contract.test.ts` starts from that state and
asserts its reads: a stale entry under the key is served, a deleted key is reloaded, and a value
loaded across a generation change is not stored.

**When Redis is down or slow.** The API **only logs, it never throws**:

```
 invalidate(deps, keys)                           (modules/catalog/cache/invalidate)
   try   MULTI SET generation, DEL keys, EXEC
         a failed queued command inside EXEC is also turned into an error
   catch → request.log.warn({ err, op: "invalidate", keys }, "cache unavailable")
 → the route returns 201 / 200 as usual; the DB write is already committed
```

- The Redis client is fail-fast: no offline queue, no retries, 200 ms command timeout, 1 s
  connect timeout, reconnect every 200 ms rising to 2 s. A dead Redis costs a request at most
  about one command timeout, not a hang.
- The warning carries the request id (`requestId`) and only the error's name, message and code
  (`toLoggableError`), never the cached values.
- Tests: `apps/private-api/src/routes/products/index.test.ts`, "with an unavailable Redis", point
  the app at a closed port and assert 201 / 200, the committed row (and event), and exactly one
  `warn` line with `op: "invalidate"`. A 404 logs no such warning.
- Recovery: both writes have a worker safety net. For a create, the worker's invalidation from
  `product.created` uses `invalidateProductListOrThrow`; for a price change, the one from
  `product.price_changed` uses `invalidateProductOrThrow`. Either event is retried until Redis is
  back (or attempts run out); meanwhile the stale entry lives at most its 60 s TTL. A same-price
  PATCH writes no event and changes nothing, so a missed invalidation there is harmless.

---

## 6. Where to look in the code

In the first table, route files and tests are relative to `apps/private-api/src/`, and services
to `packages/core/src/modules/`. Each GET also answers HEAD (Fastify default), behind the same key.

| Endpoint                             | Route file                                                                    | Core service                                               | Tests                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `POST /products`                     | `routes/products/index.ts` (`create`)                                         | `catalog/services/catalog` `createProduct`                 | `routes/products/index.test.ts`, `app.test.ts`, `routes/products/tests/cache-contract.test.ts` (Redis state after the write) |
| `PATCH /products/:id/price`          | `routes/products/index.ts` (`changePrice`)                                    | `catalog/services/catalog` `updateProductPrice`            | `routes/products/index.test.ts`, `app.test.ts`, `routes/products/tests/cache-contract.test.ts` (Redis state after the write) |
| `GET /orders?status=`                | `routes/orders/index.ts` (`list`), query in `routes/request-schemas/index.ts` | `orders/services/order` `listOrdersByStatus`               | `routes/orders/tests/read.test.ts`                                                                                           |
| `GET /orders/:id`                    | `routes/orders/index.ts` (`getById`)                                          | `orders/services/order` `getOrderById`                     | `routes/orders/tests/read.test.ts`                                                                                           |
| `GET /orders/:id/history`            | `routes/orders/index.ts` (`getHistory`)                                       | `orders/services/order-status` `getOrderStatusHistoryById` | `routes/orders/tests/read.test.ts`                                                                                           |
| `POST /orders/:id/status`            | `routes/orders/index.ts` (`changeStatus`)                                     | `orders/services/order-status` `changeOrderStatus`         | `routes/orders/tests/change-status.test.ts`                                                                                  |
| `GET /products`, `GET /products/:id` | not in this app (public-api)                                                  |                                                            |                                                                                                                              |
| `GET /health`, `GET /ready` (no key) | `createHttpApp`, `packages/core/src/platform/http/app/{health,readiness}`     | `pingDatabase`, `pingCache` (for `/ready`)                 | `app.test.ts`, `server.test.ts`, `packages/core/src/platform/http/app/create-http-app/tests/readiness.test.ts`               |

Around the routes:

| Concern                      | File (from the repo root)                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| Wiring, guarded scope        | `apps/private-api/src/app.ts`                                                               |
| Process start                | `apps/private-api/src/server.ts` (tests: `apps/private-api/src/server.test.ts`)             |
| Env                          | `apps/private-api/src/config/index.ts` (tests: `apps/private-api/src/config/index.test.ts`) |
| Key digest and compare       | `apps/private-api/src/auth/api-key/index.ts`                                                |
| `onRequest` guard            | `apps/private-api/src/auth/require-api-key/index.ts`                                        |
| HTTP app, request id, errors | `packages/core/src/platform/http/`                                                          |
| Cache keys, invalidate       | `packages/core/src/modules/catalog/cache/`                                                  |
| Shutdown                     | `packages/core/src/platform/process/lifecycle/`                                             |

---

## Decisions and known limits

What follows is decided behavior and its known limits:

- **Rate limit before the key check.** A wrong key is counted, so key guessing is limited to `RATE_LIMIT_MAX` a minute
  per IP; while Redis is down it fails open and nothing is counted (`seams/rate-limit/index.test.ts`).
- **`Idempotency-Key` on `POST /products` is optional.** Kept optional for back-office compatibility: a client that
  does not send it can still create a duplicate when it retries after a 503 whose outcome is unknown (section 3).
- **No `GET /products` here, by decision.** Catalog reads live in public-api; adding them here would be a feature.
