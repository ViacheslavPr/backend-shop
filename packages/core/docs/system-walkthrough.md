# Orders Lab: how the system works

A walkthrough in diagrams, to read together. Each diagram is followed by a few lines on what to look at.
Every name in here is a real file or function, checked against the code after fixes F1–F23
(`packages/core/docs/2026-12-12-fixes-plan.md`). Paths are relative to the repo root.

---

## 1. The big picture

```
   Shop users (web/mobile)                     Back office (internal tools)
            │ HTTPS, Bearer JWT                            │ HTTPS, x-api-key
            ▼                                              ▼
   ┌────────────────────┐                      ┌──────────────────────┐
   │  apps/public-api   │                      │  apps/private-api    │
   │  auth, products,   │                      │  products (write),   │
   │  my orders         │                      │  all orders, status  │
   └───┬───────────┬────┘                      └────┬────────────┬────┘
       │ reads,    │ read-through         invalidate │            │ reads,
       │ writes    │ cache                cache keys │            │ writes
       │           │        ┌─────────────┐          │            │
       │           └───────►│    Redis    │◄─────────┘            │
       │                    │    cache    │◄─── worker (below)    │
       │                    └─────────────┘                       │
       ▼                                                          ▼
   ┌──────────────────────────── PostgreSQL ─────────────────────────┐
   │ users, refresh_tokens, products, orders, order_items,           │
   │ order_status_history, outbox_events                             │
   └──────────────────────────────┬──────────────────────────────────┘
                                  │ polls outbox_events
                          ┌───────▼────────┐
                          │  apps/worker   ├──► Redis: invalidates the product cache
                          │  outbox loop   ├──► logs "notification: …" (stand-in for email/push)
                          └────────────────┘
```

- **Three processes, one database.** Every app uses `@orders/core` for business rules, and `@orders/contracts` holds the Zod shapes of every request, response and event.
- **The APIs contain no business rules.** A route only parses the request, calls a core service, and maps the result to a DTO. The worker is the exception: it owns the outbox loop, including its own claim/mark SQL and the retry rules.
- **Redis holds the product cache and the rate-limit counters, and neither is required.** If Redis is down, API reads fall back to Postgres, API invalidations only log a warning and the rate limits fail open, so no HTTP request fails. The worker's invalidation does fail: the `product.price_changed` or `product.created` event is retried with a growing pause (2 s, 4 s, ... up to 512 s) and, after `MAX_ATTEMPTS` (default 10, about 17 minutes), marked dead. Cached entries still expire after 60 s (`CATALOG_TTL_SECONDS`).

---

## 2. What happens to one HTTP request

```
 request ──► Fastify (createHttpApp, packages/core/src/platform/http/app/create-http-app)
               │
               ├─ request-id: keep the client's x-request-id if it matches ^[A-Za-z0-9._-]{1,128}$,
               │              otherwise generate a UUID → echoed in the x-request-id response
               │              header and as requestId in every log line of that request
               ├─ rate limit: root onRequest hook, before any auth; count the client IP in Redis
               │  in the bucket of the matched route → over the limit 429 RATE_LIMITED
               │  (/health, /ready exempt, public-api also /docs and /openapi.json;
               │  Redis down → served, warning logged)
               ├─ private-api: x-api-key onRequest hook on the whole scope (before body parsing)
               ├─ public-api, /orders* only: onRequest hook (before body parsing) checks the
               │  Bearer JWT (15 min) without a query, then userExists; deleted user → same 401
               ├─ Fastify parses the body: not JSON → 400, wrong content-type → 415
               ▼
            route handler (apps/<api>/src/routes/<name>/index.ts)
               │ 1. parseRequest(Schema, request.body | query | params | headers)   ← Zod, from contracts/core
               │ 2. call a service    createOrder(deps, input) …                    ← @orders/core
               │ 3. map               toOrderDto(order)                             ← contract shape
               ▼
            200/201 JSON, 204 empty (logout)
               ╳  anything thrown
               ▼
            error handler (platform/http/errors/error-handler)
               DomainError          ─► DOMAIN_ERROR_STATUS (400, 401, 404, 409, 422)
               parseRequest failure ─► 400 VALIDATION_FAILED with details.issues
               UnauthorizedError    ─► 401 UNAUTHORIZED + WWW-Authenticate (Bearer in public-api,
                                        ApiKey header="x-api-key" in private-api)
               Fastify 4xx          ─► same status (bad JSON 400, text/plain 415, …)
               RateLimitedError     ─► 429 RATE_LIMITED + Retry-After, X-RateLimit-*
               no route             ─► 404 ROUTE_NOT_FOUND
               database unavailable ─► 503 SERVICE_UNAVAILABLE + Retry-After: 1 (P1001, P1017,
                                        too many clients, terminated or starting-up server,
                                        full pool, lost connection; logged, never leaked)
               anything else        ─► 500 INTERNAL (logged, never leaked)
               ▼
            application/problem+json  { type: "about:blank", title, status, code, detail?,
                                       instance, requestId, details? }
```

- **An unavailable database is 503, not 500.**
  - A failure that a retry may fix answers `SERVICE_UNAVAILABLE` with `Retry-After: 1` and the fixed detail "Database unavailable"; the driver message, which names the host, only goes to the log; the error line of a statement timeout also carries `dbFailure: 'statement_timeout'`, so an always-slow query stands out.
  - The list is complete: Postgres unreachable (P1001), socket timeout (P1008), server closed the connection (P1017), too many clients (P2037, 53300), a backend terminated or a server shutting down or starting up (SQLSTATE 57P01, 57P02, 57P03, as P2039 or P2010), a statement canceled at `statement_timeout` (57014; only a `pg_cancel_backend` cancel, "canceling statement due to user request", stays 500, so a server in another `lc_messages` locale errs toward 503), no transaction start within the wait (P2028 "Unable to start a transaction in the given time"), and three plain node-postgres Errors the adapter does not convert: no pool slot in time ("timeout exceeded when trying to connect"), a new connection timed out ("Connection terminated due to connection timeout") and the server closed the socket ("Connection terminated unexpectedly").
  - Constraint violations, missing rows, expired transactions and other SQLSTATEs stay 500.
  - `Retry-After` is short on purpose: a closed port or a restart is often over within a second, and a full pool answers only after the client has already waited `DATABASE_CONNECT_TIMEOUT_MS` (3 s).
  - A 503 can hide a committed write: a connection lost after `COMMIT` reached the server leaves the outcome unknown, so retrying a write that is not idempotent can apply it twice. `POST /orders` is protected by its `Idempotency-Key`; `POST /auth/register` answers 409 `EMAIL_TAKEN` on the retry; private-api's `POST /products` takes an optional `Idempotency-Key` (same rules, global per key) and can create a duplicate only for a client that does not send one. The worker has no HTTP answer to give: it fails the batch and pauses as before.
  - Shapes and list: `isDatabaseUnavailable` in `platform/db/db-unavailable` (Prisma-free, so `@orders/core/http` never loads the Prisma runtime), pinned by `testing/db/db-failures`.
- **Probes.** `GET /health` (liveness) is static and touches neither store. `GET /ready` (readiness, no auth in either API) runs `SELECT 1` and `PING` concurrently and answers 200 while Postgres is up (Redis is only reported) and 503 `not_ready` when it is down. Each ping has its own timeout (`DATABASE_PING_TIMEOUT_MS`, `CACHE_PING_TIMEOUT_MS`); the `SELECT 1` also carries a server-side `statement_timeout` of the same length, set with `set_config(…, true)` in its own transaction (`platform/db/query-with-statement-timeout`), so PostgreSQL frees a stalled connection itself. Concurrent probes share one check (`singleFlight`, `shared/single-flight`), so a flood of unauthenticated `/ready` requests costs one connection per check, not per request. A shared check may have started shortly before a request arrived, but no request gets the result of a check that settled before it arrived: nothing is cached. Connections that cannot be opened are given up after `DATABASE_CONNECT_TIMEOUT_MS` (3 s, `platform/db/create-prisma-client`), which also bounds the wait for a free pool slot. Every connection also starts with a `statement_timeout`: `DATABASE_STATEMENT_TIMEOUT_MS` (4 s, below the 5 s `DATABASE_TRANSACTION_TIMEOUT_MS`) in the APIs, `WORKER_STATEMENT_TIMEOUT_MS` (25 s, below the 30 s batch transaction timeout) in the worker; a statement past it is canceled (57014) and the APIs answer 503. The statement timeout is always the shorter of the pair (`createPrismaClient` refuses any other): Prisma does not abort a query in flight when its transaction expires, so the other order would turn a late lock into an expired transaction, a 500. Every connection also starts with `idle_in_transaction_session_timeout` `IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS` (5 s) past its client's transaction timeout (`DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS`, 10 s, in the APIs; 35 s in the worker), so it ends a session left idle inside a transaction the client gave up but no live transaction that keeps to the client's timeout (a per-call `$transaction` timeout longer than the client's is not covered: `testPrisma` therefore sets `TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS` above its longest lock gate), and with TCP keepalive (`keepAlive: true`, first probe after `DATABASE_KEEPALIVE_INITIAL_DELAY_MS`, 10 s of silence, instead of the OS default of about 2 h), so a vanished peer is noticed within that delay plus the OS's probe interval and count. The HTTP server gives a client `HTTP_REQUEST_TIMEOUT_MS` (30 s, `platform/http/app/create-http-app`, above the transaction timeout) to send a whole request; a client that stalls mid-headers or mid-body gets Node's `408` and its connection is closed (Fastify 5 sets no request timeout by default, which also turns off Node's 300 s one). An idle keep-alive connection is left to `keepAliveTimeout`.
- **Rate limits.** `createHttpApp({ rateLimit })` (`platform/http/app/rate-limit`) counts every request per client IP in
  Redis: an atomic Lua `INCR` + `PEXPIRE` on `orders:rate-limit:<bucket>:<ip>`, a fixed window, so all replicas share
  one count. A bucket is a named set of `METHOD /pattern` routes with a stricter limit (public-api's `credentials` and
  `session`); the rest count in `global`. The client IP is the TCP peer, or with `TRUST_PROXY` (a list of proxies, never
  `true`) the nearest (rightmost) `X-Forwarded-For` hop that is not a trusted proxy. When Redis cannot count, the
  request is served (fail open) and `throttledWarn` logs one warning a minute: a Redis outage must not become an API
  outage, at the cost of no brute-force limit meanwhile.
- **Errors have one shape everywhere:** `ProblemDetails` in `packages/contracts/src/shared/problem`. Clients switch on `code`, not on the message text.
- **The order of the steps matters.** Auth runs in an `onRequest` hook in both APIs, before Fastify parses the body and before `parseRequest`, so a caller without credentials gets 401 rather than 400 / 413 / 415 or a validation error. In public-api only `/orders*` is guarded; on the open routes Fastify still rejects a body that is not JSON (400 / 415) before the handler. Only the rate limit runs earlier: a client over its limit gets 429 even with bad credentials.

---

## 3. Placing an order (idempotent)

```
 POST /orders   Authorization: Bearer …   Idempotency-Key: k1   { items: [{productId, quantity}] }
   │
   ▼  createOrder (packages/core/src/modules/orders/services/order)
   │  no Idempotency-Key header → 400 (checked in the route)
   │  merge duplicate productIds, compute requestHash (SHA-256 of the sorted items)
   │
   │  ┌──────────────────────── one DB transaction ───────────────────────────┐
   │  │ order with (userId, k1) exists?                                       │
   │  │   ├─ yes, same requestHash      → return it as it is now      ──► 200 │
   │  │   ├─ yes, different requestHash → IdempotencyConflictError    ──► 409 │
   │  │   └─ no:                                                              │
   │  │        user exists?            no → NotFound(user) → route: 401        │
   │  │          (auth hook checked it too; this covers a delete in between)  │
   │  │        snapshot current prices of products  missing → 422             │
   │  │        INSERT order + order_items (prices frozen in the order)        │
   │  │        history: null → CREATED                                        │
   │  │        outbox: order.created                                          │
   │  └────────────────────────────────────────────────── commit ──► 201 ─────┘
   │
   └─ two requests with the same key at the same moment?
        the loser hits UNIQUE(user_id, idempotency_key) → re-reads the winner's order
        → same hash: 200 replay   different hash: 409
```

- **Retries are safe.** A client may resend the same request with the same key any number of times and gets one order. The replay returns the order as it is now, so it may already be CONFIRMED.
- **Prices are copied into `order_items`.** A later price change never alters an existing order.
- **The order, its history and its event are written in one transaction.** Either all three exist or none does.

---

## 4. Order status: a small state machine

```
          ┌─────────┐   confirm   ┌───────────┐   ship    ┌─────────┐
 (null) ─►│ CREATED ├────────────►│ CONFIRMED ├──────────►│ SHIPPED │  (final)
          └─────────┘             └───────────┘           └─────────┘
          any other move → 409 INVALID_STATUS_TRANSITION
```

```
 POST /orders/:id/status  (private-api)  { toStatus: "CONFIRMED" }
   │  changeOrderStatus (modules/orders/services/order-status), one transaction:
   │   read current status (missing → 404)
   │     ─► allowed? (no → 409 INVALID_STATUS_TRANSITION)
   │     ─► UPDATE … WHERE status = <what we read>
   │                                         │
   │                          0 rows updated ┤ order gone      → 404
   │                                         └ status changed  → 409 CONCURRENT_MODIFICATION
   │   history: CREATED → CONFIRMED
   │   outbox:  order.status_changed
   ▼
 200 order
```

- **Two operators click "confirm" at the same time.** One wins. The other gets 409 (`CONCURRENT_MODIFICATION`, or `INVALID_STATUS_TRANSITION` if it read the status after the winner committed) and writes no second history row.
- **Allowed moves:** `ALLOWED_TRANSITIONS` in `modules/orders/entities/order-status`.

---

## 5. Events: transactional outbox → worker

```
  createOrder, changeOrderStatus,             apps/worker: full batches back to back,
  createProduct, updateProductPrice           then waits pollInterval (longer after a
                                              failed tick: doubling, at most 30 s)
  (each in its own tx)
 ┌────────────────────────────┐             ┌──────────────────────────────────────────────────────┐
 │ business rows              │             │ BEGIN                                                │
 │ + INSERT outbox_events     │  commit     │ SELECT … WHERE processed_at IS NULL                  │
 │   (type, payload, version, ├────────────►│        AND attempts < max                            │
 │    request_id)             │             │                                                      │
 └────────────────────────────┘             │        AND next_attempt_at <= clock_timestamp()      │
                                            │   ORDER BY occurred_at, id LIMIT batch               │
                                            │   FOR UPDATE SKIP LOCKED   ← many workers OK         │
                                            │ for each event:                                      │
                                            │   decode (Zod, contracts/events)                     │
                                            │   handle:                                            │
                                            │     product.created       → invalidate list          │
                                            │     product.price_changed → invalidate cache         │
                                            │     order.created         → notification log         │
                                            │     order.status_changed  → notification log         │
                                            │   ok   → processed_at = clock_timestamp()            │
                                            │   fail → attempts + 1, last_error,                   │
                                            │          next_attempt_at = clock_timestamp() + pause │
                                            │          (2, 4, 8 … 512 s, at most 600 s)            │
                                            │          (attempts = max → "dead", stop)             │
                                            │ COMMIT                                               │
                                            └──────────────────────────────────────────────────────┘
```

- **Why an outbox?** The event is saved in the same transaction as the change. If the change commits, the event is guaranteed to exist. There is no "saved the order but lost the message" case.
- **Delivery is at least once.** An event can run twice, so handlers must be safe to repeat: they only write logs or invalidate the cache (delete keys and renew the catalog generation).
- **The loop.** While batches come back full and clean, the worker takes the next one at once; it waits `pollInterval` after a short batch or a batch with a failed event. Each batch is its own transaction. A tick that fails as a whole (Postgres down) backs off: `max(poll, min(poll × 2^n, 30 s))` after `n` failed ticks in a row (`MAX_FAILURE_BACKOFF_MS`), back to `pollInterval` after the first success.
- **Many workers can run side by side.** `SKIP LOCKED` keeps two workers from taking the same event.
- **A failed event waits before its retry.** Each failure doubles the pause (2 s, 4 s, … capped at 600 s). With the default 10 attempts an event survives about 17 minutes of failures, so a short Redis outage no longer kills it.
- **The request id travels with the event.** The outbox repository stores the `requestId` of the request being served (`request_id`, NULL outside a request). The worker handles each event inside a log context with that `requestId` and the event's `eventId`, so its notification, failed and dead lines carry the id of the request that caused them.
- **Old processed events are deleted.** Once an hour (`OUTBOX_CLEANUP_INTERVAL_MS`) the worker deletes events processed more than a week ago (`OUTBOX_RETENTION_HOURS`), 1000 rows per DELETE. Events that were never processed, pending or dead, are kept.

---

## 5a. Following one request through the logs

Every line is JSON. The request-id step above opens an `AsyncLocalStorage` log context for the whole request
(`platform/logger/log-context`); the logger's mixin copies its `requestId` onto every line written inside it, by any
logger: Fastify's `incoming request` / `request completed`, a service's `operation started` / `operation finished`
(debug, with `durationMs`), a cache warning, a `slow query` or `slow redis command` warning. The outbox carries the id
to the worker (section 5). So one filter shows a request from the HTTP call to the last notification it caused:

```sh
jq -c 'select(.requestId == "3f1c...")' public-api.log private-api.log worker.log
```

The request-id hook runs before the rate limit, so a `429 RATE_LIMITED` line and the limiter's fail-open warning
carry the id as well.

A line written outside any request (start-up, the worker's batch line, a Redis reconnect) has no `requestId`. The
Redis client's error listener is bound to the context it was created in, so a reconnect a request's command set off
is not logged under that request's id.

---

## 6. Product cache: how a stale price is kept out

```
 public-api  GET /products/:id                         private-api  PATCH /products/:id/price
   │ cachedProduct(…) = readThrough                      │ updateProductPrice: lock row, UPDATE,
   │                                                     │   outbox product.price_changed  (one tx)
   ▼                                                     │ then the route: invalidateProduct(id)
 MGET  generation, product:<id>                          ▼
   ├─ hit  → return cached                            MULTI
   └─ miss → load from Postgres                         SET  generation = new random UUID
            store ONLY IF generation is unchanged       DEL  product:<id>, product list
            (Lua script: compare-and-set)             EXEC
                                                         ▲
                     worker, on product.price_changed ───┘  (second invalidation = safety net)

 private-api  POST /products
   │ createProduct: INSERT product + outbox product.created  (one tx)
   │ then the route: invalidateProductList: MULTI SET generation, DEL product list, EXEC
   ▼
 worker, on product.created → the same MULTI again (safety net; product keys untouched)
```

- **The race this prevents:**
  1. Reader A loads the old price.
  2. The admin changes the price and the cache is cleared.
  3. A stores the old price back into the cache.

  The generation token changed in step 2, so A's store in step 3 is refused.

- **Worst case.** If Redis is unreachable for both the API and the worker, a cached price (or a list without the new product) stays at most 60 s (the cache TTL).
- **An unchanged price** writes no UPDATE and no outbox event, so only the API invalidation runs. A missing product → 404 before any invalidation.
- **Invalidation happens twice,** for a price change and for a new product alike. The API does it right after the write. The worker does it again from the event (`product.price_changed` or `product.created`), in case the API's attempt failed because Redis was down.
- **A new product** only drops the list: a missing product is never cached, so there is no product key to delete.

---

## 7. Login and refresh tokens

```
 POST /auth/login {email, password}
   verifyCredentials: argon2id; unknown email and wrong password look identical
   (same error, comparable time: a dummy hash is verified for unknown emails
   and for undecodable legacy hashes)
   ▼
   access token  = JWT, 15 min, stateless            refresh token = 32 random bytes; only its
                                                     SHA-256 is stored in the DB;
                                                     new family F1 per login/register, 30 days
```

```
 POST /auth/refresh  with R1                               (one transaction, row locked)
   R1 active?            → issue R2 (same family F1, same expiry), mark R1 "replaced by R2"
   R1 already replaced?  → REUSE: someone has a stolen copy → revoke the whole family F1 → 401
   R1 unknown/expired/revoked? → 401 INVALID_REFRESH_TOKEN

   family F1:  R1 ──replaced──► R2 ──replaced──► R3 (active)
                ▲
                └── presented again = theft signal → F1 revoked: that one login's session is over
                                       (user and thief alike); other logins are unaffected

 POST /auth/logout with any token of F1 → revoke F1 (unknown token: still 204, reveals nothing)
```

- **Rotation never extends the 30 days.** A login lives at most 30 days, however often it refreshes.
- **Access tokens are stateless.** One already issued stays valid for up to 15 min after logout or reuse detection.

---

## 8. How the code is laid out

```
packages/contracts      Zod shapes only (HTTP + events). Also used by the frontend.
        ▲
packages/core
  src/modules/<catalog|auth|orders|outbox>/   only the folders it needs:
        services/<name>/       business rules, owns the transaction
        repositories/<name>/   the only module code that talks SQL / Prisma
        entities/<name>/       domain types + pure rules (e.g. ALLOWED_TRANSITIONS)
        mappers/<name>/        entity → DTO
        cache/<name>/          cache keys + read-through / invalidate
  src/platform/             Fastify app, errors, logger, db client, redis client, env, shutdown
  src/shared/               domain errors, pagination, time, single-flight, succeeds-within, read-field, sha256-hex
  src/seams/                tests of joints between modules, and the guards (constants, english-only,
                            openapi-schemas, service-readmes)
        ▲
apps/public-api  apps/private-api   wiring only: config, routes, auth
apps/worker                        the outbox loop, incl. its own claim/mark SQL on outbox_events

 module edges:   orders ──► catalog ──► outbox
                 orders ──────────────► outbox          auth → nothing
 every unit = a folder:  services/order/index.ts + index.test.ts (+ tests/<flow>.test.ts)
```

---

## 9. API documentation (OpenAPI)

```
 the same Zod schema ──► parseRequest (validates, as today)
                    └──► routes/operations ──► buildOpenApiDocument ──► OpenAPI 3.1
                                                                          │
                     public-api:  /docs (Swagger UI) + /openapi.json ◄────┤
                     private-api: /openapi.json behind x-api-key     ◄────┘
                     apps/<api>/openapi.json committed, so API changes show in PR diffs

 tests keep it honest: every route documented, every test response checked against the document
```

Served since O5: public-api `/docs` and `/openapi.json`, private-api `/openapi.json` behind the key. Plan: `packages/core/docs/2026-12-12-openapi-plan.md`.
