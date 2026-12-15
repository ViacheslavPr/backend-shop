# public-api: how it works

A walkthrough of every flow in `apps/public-api`, endpoint by endpoint, to read with a colleague.
For the system as a whole (the three apps, the outbox, the order state machine, the code layout),
read [the system walkthrough](../../../packages/core/docs/system-walkthrough.md) first. This page
does not repeat it.

Every statement here was checked against the code. Paths are relative to the repo root. Where the code
leaves something open, the text says so. Limits are named by their constant in `@orders/contracts`
(`packages/contracts/src`), with the value in brackets.

---

## 1. What this app is

The HTTP API for shop users (web and mobile). It lets a person register, log in, keep a session
alive with refresh tokens, browse the catalog, place orders and read their own orders.

```
  shop user (web / mobile)
        |  HTTP (TLS at the ingress), JSON, "Authorization: Bearer <JWT>" on /orders*
        v
  +-------------------------------+
  | apps/public-api  (port 3000)  |      no business rules here: parse, call
  |  /auth/*   /products*         |      @orders/core, map to a contract DTO
  |  /orders*  /health  /ready    |
  +------+-----------------+------+
         |                 |
         | reads/writes    | product reads only (read-through, TTL 60 s)
         v                 v
  +--------------+     +--------+   invalidated by      +-------------------+
  | PostgreSQL   |     | Redis  |<----------------------| apps/private-api  |
  | users        |     | cache  |   (price change,      | apps/worker       |
  | refresh_     |     +--------+    new product)       +-------------------+
  |  tokens      |                                               ^
  | orders, ...  |-- outbox_events (order.created) --------------+  polled by the worker
  +--------------+
```

**It owns:**

- users and their refresh tokens (register, login, refresh, logout);
- creating orders for the logged-in user, and reading that user's orders and their history.

**It does not:**

- write products or change order status. Those are back-office writes in `apps/private-api`.
- handle events. It only appends `order.created` to `outbox_events`; `apps/worker` delivers it.
- invalidate the product cache. It only reads through it; private-api and the worker clear it.

---

## 2. Startup and shutdown

### Environment (`apps/public-api/src/config/index.ts`)

| Variable                     | Required | Default   | Rule                                                                                                  |
| ---------------------------- | -------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `PORT`                       | no       | `3000`    | digits only, 1..65535                                                                                 |
| `HOST`                       | no       | `0.0.0.0` | non-empty                                                                                             |
| `DATABASE_URL`               | yes      | -         | non-empty string                                                                                      |
| `REDIS_URL`                  | yes      | -         | URL with scheme `redis` or `rediss`                                                                   |
| `JWT_SECRET`                 | yes      | -         | at least 32 **bytes** (UTF-8); the length check trims the value, signing uses it exactly as given     |
| `LOG_LEVEL`                  | no       | `info`    | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`; empty = unset                           |
| `SHUTDOWN_TIMEOUT_MS`        | no       | `10000`   | digits only, 1..600000                                                                                |
| `TRUST_PROXY`                | no       | empty     | proxy addresses, CIDR networks or `loopback`/`linklocal`/`uniquelocal`, comma-separated; never `true` |
| `RATE_LIMIT_MAX`             | no       | `100`     | digits only, 1..1000000, per minute per IP, the `global` bucket                                       |
| `RATE_LIMIT_CREDENTIALS_MAX` | no       | `10`      | digits only, 1..1000000, `credentials` bucket (login, register)                                       |
| `RATE_LIMIT_SESSION_MAX`     | no       | `30`      | digits only, 1..1000000, `session` bucket (refresh, logout)                                           |
| `SLOW_QUERY_MS`              | no       | `200`     | digits only, 0..60000; slower statements are logged at warn as `slow query`                           |
| `SLOW_REDIS_MS`              | no       | `50`      | digits only, 0..60000; slower Redis commands are logged at warn as `slow redis command`               |

Shared rules come from `baseEnvShape` in `packages/core/src/platform/process/env/env-schemas`.
Every invalid variable is reported in one `ConfigError`. `loadConfigOrExit` prints it to stderr
(config is read before the logger exists, since the logger's level comes from the config) and exits 1. The message names
the variable but never echoes a secret value. `pnpm start` / `pnpm dev` run
`node --env-file-if-exists=.env` (dev adds `--watch`), so `.env` is loaded if it exists.

### What `server.ts` builds

```
 node src/server.ts
   |
   | 1. loadConfigOrExit(() => loadConfig(process.env))   bad env -> stderr, exit 1
   | 2. createLogger({ service: 'public-api', level })  pino, ISO time, redacts
   |                                                    authorization, x-api-key,
   |                                                    password, token, refreshToken,
   |                                                    accessToken (top level and one
   |                                                    level deep only)
   | 3. createPrismaClient(DATABASE_URL, { slowQueries: PrismaPg adapter; no query runs
   |      { log, thresholdMs: SLOW_QUERY_MS } })        before listen; connect timeout
   |                                                    3000 ms (also bounds the wait
   |                                                    for a free pool slot)
   |    observeSlowRedisCommands({ log,                 warn per slow Redis command
   |      thresholdMs: SLOW_REDIS_MS })
   | 4. createRedisClient(REDIS_URL, logger)    fail-fast ioredis:
   |                                             no offline queue, no retries,
   |                                             command timeout 200 ms,
   |                                             connect timeout 1000 ms,
   |                                             reconnect every min(n*200, 2000) ms,
   |                                             'error' -> warn "redis connection error"
   | 5. buildApp({ prisma, redis, logger, jwtSecret, rateLimits, trustProxy,
   |              now: () => new Date() })
   | 6. buildShutdownDeps + handleShutdownSignals(SIGTERM, SIGINT)
   | 7. listenOrExit(port, host)   fails (e.g. port taken) -> log "failed to start
   v                                server", disconnect Redis and the DB, exit 1
 listening
```

Redis being down at startup is not an error: the app starts and serves products from Postgres
(`server.test.ts`, "server process with an unreachable Redis"). `GET /health` (liveness) is static: it
checks neither Postgres nor Redis and always answers `{ "status": "ok" }`.

`GET /ready` (readiness, no token) asks both on every request, concurrently: PostgreSQL with `SELECT 1` (`pingDatabase`,
`packages/core/src/platform/db/ping-database`) and Redis with `PING` (`pingCache`,
`packages/core/src/platform/cache/ping-cache`). Each ping has its own timeout (`DATABASE_PING_TIMEOUT_MS`,
`CACHE_PING_TIMEOUT_MS`), so a host that accepts the connection and never answers cannot hold the probe. The database
ping also carries a server-side statement timeout of the same `DATABASE_PING_TIMEOUT_MS`
(`set_config('statement_timeout', …, true)` in the ping's own transaction,
`packages/core/src/platform/db/query-with-statement-timeout`), so even a stalled connection is released: PostgreSQL
cancels the statement (57014) and the connection goes back to the pool without the setting, which ends with the
transaction. Every other query has a server-side limit too: each connection the app opens starts with
`statement_timeout` = `DATABASE_STATEMENT_TIMEOUT_MS` (4 s, sent by `createPrismaClient` in the connection's startup
packet). A statement that runs, or waits for a lock, longer is canceled by PostgreSQL (57014), its transaction rolls
back, and the request answers 503 `SERVICE_UNAVAILABLE` with `Retry-After: 1` (see "The error handler"). It is strictly
below `DATABASE_TRANSACTION_TIMEOUT_MS` (5 s), the interactive-transaction timeout `createPrismaClient` gives every
`$transaction` that sets none, and `createPrismaClient` refuses a pair that is not. The order matters because Prisma
7.10 does not abort a query in flight when its transaction expires: were the statement timeout the longer one, a lock
released between the two would let the statement through on an expired transaction, whose commit fails with P2028,
a 500. Both are shorter than `HTTP_SHUTDOWN_TIMEOUT_MS` (10 s). The ratio is tested end to end at a scaled-down
pair (`TEST_SCALED_STATEMENT_TIMEOUT_MS` 1 s, `TEST_SCALED_TRANSACTION_TIMEOUT_MS` 1.25 s, the lock held past both). The
ping's `set_config` still overrides it for its own transaction only. Each connection also starts with
`idle_in_transaction_session_timeout` = `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS` (10 s, 5 s past the client's
transaction timeout): a session left idle inside a transaction the client gave up is terminated by PostgreSQL and its
locks released. It cannot end a live transaction of the app, whose transactions all use the client's 5 s timeout; a
per-call `$transaction` timeout longer than that would need a longer idle timeout too. TCP keepalive is on for every
connection, with the first probe after 10 s of silence (`DATABASE_KEEPALIVE_INITIAL_DELAY_MS`, not the OS default of
about 2 h), so a peer that vanished without closing is noticed within that delay plus the OS's probe interval and count.
A connection to an unreachable host is released by the client's connect timeout (`DATABASE_CONNECT_TIMEOUT_MS`, 3 s,
`packages/core/src/platform/db/create-prisma-client`), so repeated probes against such a host never fill the pool. The
same 3 s also bound the wait for a free pool slot: in production, when all 10 connections are busy, a plain query fails
after 3 s instead of queueing, and the API answers 503 `SERVICE_UNAVAILABLE` with `Retry-After: 1`, like any other
unavailable-database error (see "The error handler" in section 3). Concurrent probes share one check (`singleFlight`,
`packages/core/src/shared/single-flight`): a request that arrives while a check is in flight awaits that check's answer,
so there is one `SELECT 1` and one `PING` at a time however many probes come in, and a flood of unauthenticated `/ready`
requests against a slow database takes one pool connection per check, not one per request. A shared check may have
started shortly before a request arrived, but a request never gets the result of a check that settled before it arrived:
nothing is cached, and the first probe after a check settles starts a fresh one. The database is required, Redis only
reported:

```
 200 { "status": "ready",     "checks": { "database": "up",   "cache": "up" | "down" } }
 503 { "status": "not_ready", "checks": { "database": "down", "cache": "up" | "down" } }
```

Both are `application/json` (not a problem), with the shape `ReadinessResponse` from `@orders/contracts`.
`server.test.ts` gets `/ready` 200 with `cache: "down"` when Redis is on a closed port.

### Graceful shutdown (`packages/core/src/platform/process/lifecycle/shutdown`)

```
 SIGTERM or SIGINT
   |
   | log "shutting down"
   | start timer SHUTDOWN_TIMEOUT_MS (unref'd) ----------------------+
   |                                                                 |
   | 1. app.close()          Fastify stops accepting, finishes       |
   |                          in-flight requests                     |
   | 2. disconnectCache       redis.disconnect(), synchronous        |
   | 3. disconnectDatabase    prisma.$disconnect()                   |
   |    each step runs even if an earlier one failed (a sync throw   |
   |    included); a failure is logged with { err } on its own:      |
   |    "failed to close server" / "failed to disconnect cache" /    |
   |    "failed to disconnect database"                              |
   |                                                                 |
   | exit 0 only if all three steps succeeded, else exit 1 (once)    |
   v                                                                 v
 exit                              timer fires first -> log "forcing exit before
                                   shutdown completed", exit 1

 second signal during shutdown -> forced exit 1 at once
```

Only the first of "done", "timeout" and "second signal" exits the process.

---

### Logs and the request id

Every line of a request carries `requestId` (the id echoed in `x-request-id`), written by any logger: the request id
`onRequest` hook runs the rest of the request inside `runWithLogContext({ requestId })`
(`packages/core/src/platform/logger/log-context`) and the logger's mixin adds the field. Fastify's own label is
`requestId` too (`LogController({ requestIdLogLabel })` in `createHttpApp`), so `incoming request` and `request
completed` carry it once. `POST /orders` stores it on the `order.created` outbox event (`outbox_events.request_id`),
so the worker's `notification: order created` line has the same id. At `debug`, `createOrder` and `rotateRefreshToken`
write `operation started` / `operation finished` (`order.create`, `refresh_token.rotate`; the token is never logged)
with `outcome` and `durationMs`. A statement slower than `SLOW_QUERY_MS` logs `slow query` (SQL text only), a Redis
command slower than `SLOW_REDIS_MS` logs `slow redis command` (command name only), both at warn.
`jq -c 'select(.requestId == "<id>")'` over the API and worker logs shows one request end to end.
The request id hook is the first root `onRequest` hook (request id, then rate limit, then auth), so the `429
RATE_LIMITED` line and the fail-open warning carry the id too, and the limiter's counting script shows up in the
slow-command hook as one `eval` per counted request, without its key or the client IP.

## 3. Request pipeline in this app

`buildApp` (`apps/public-api/src/app.ts`) calls `createHttpApp` from core and registers
`authRoutes`, `productRoutes` and `guardedOrderRoutes`. The last is a scope that adds the
`requireUser` `onRequest` hook and only then registers `orderRoutes`, so every `/orders*` route
(HEAD included) passes the hook and no route can be added outside it. It is the only hook this app
registers. Core's `createHttpApp` adds two root `onRequest` hooks before it: the request id, then the rate limit.

```
 HTTP request
   |
   | undecodable URL (e.g. /%) -> 400 BAD_REQUEST via frameworkErrors, before auth
   | Fastify routing (method + path); unknown -> 404 ROUTE_NOT_FOUND
   | request id: x-request-id if it matches ^[A-Za-z0-9._-]{1,128}$, else a new UUID
   |             (a repeated header is also replaced); onRequest hook echoes it back
   | rate limit (root onRequest, before requireUser): /health, /ready, /docs*, /openapi.json
   |     skip it; otherwise count the client IP in Redis in the route's bucket (credentials,
   |     session or global) -> over the limit 429 RATE_LIMITED + Retry-After; Redis down -> served
   | requireUser (onRequest, only /orders*):
   |     1. authenticate(request)  bad or missing token -> 401, no database query
   |     2. userExists(userId)     one read by primary key; missing -> the same 401
   |                               (Postgres unavailable -> 503 SERVICE_UNAVAILABLE)
   |     3. rememberUser(request, userId)  for the handler (auth/request-user, a WeakMap)
   | body parsing (only application/json):
   |     other content type (incl. text/plain) -> 415 UNSUPPORTED_MEDIA_TYPE
   |     broken JSON, or empty body with application/json -> 400 BAD_REQUEST
   |     body > 1 MiB (Fastify default, not overridden) -> 413 PAYLOAD_TOO_LARGE
   v
 route handler
   | 1. authenticatedUser(request) only on /orders*; the id the hook stored
   | 2. parseRequest(Schema, ...)  Zod; failure -> 400 VALIDATION_FAILED
   | 3. core service               domain errors -> status by DOMAIN_ERROR_STATUS
   | 4. mapper -> DTO              JSON, 200 / 201 / 204
   v
 error handler (anything thrown)  -> application/problem+json
```

### Rate limits (`packages/core/src/platform/http/app/rate-limit`)

`buildApp` passes `rateLimitOf(deps)` to `createHttpApp`, which registers `@fastify/rate-limit` with `global: false`
and adds one root `onRequest` hook that picks the limiter by method and Fastify's matched route pattern
(`request.routeOptions.url`), so a query string or a percent-encoded path counts in the same bucket, and a `HEAD`
counts in the bucket of its `GET`. Variants Fastify does not route (trailing slash, other case) are 404 and not
counted. The counter is one Lua `INCR` + `PEXPIRE` in Redis (`rate-limit-store`), atomic across replicas. Because the
hook is on the root it runs before `requireUser`: a refused token still uses up the client's count. A bucket naming a
route the app does not register makes `app.ready()` fail. Limits, `TRUST_PROXY` and fail-open: the README, Rate limits.

Note the order: on `/orders*` the token and the user are checked in `onRequest`, **before**
Fastify parses the body, so "401 before 400" holds for the framework errors (415, 400
`BAD_REQUEST`, 413) as well as for the Zod validation in the handler. On the other routes body
parsing still runs before the handler.

The user id is passed from the hook to the handler via a WeakMap accessor (`auth/request-user`)
rather than Fastify's `request.getDecorator<T>`, because that generic returns an unchecked `T` (a
hidden cast); the WeakMap needs no named type, so `types.ts` is unchanged.

Common errors: every limited endpoint can answer 429 `RATE_LIMITED`, every endpoint with a body can also answer 400
`BAD_REQUEST` / 413 / 415, every endpoint with a path parameter 414 `URI_TOO_LONG` (a parameter over Fastify's default
`maxParamLength`, answered before any hook), and every DB-backed endpoint 503 `SERVICE_UNAVAILABLE` (database
unavailable) and 500 `INTERNAL`.
Any request whose headers and body do not arrive within `HTTP_REQUEST_TIMEOUT_MS` (30 s) gets `408 Request Timeout`
from Node itself, before routing and hooks: no body (no problem+json, no `x-request-id`), and the connection is
closed. The tables in section 4 do not repeat them.

### `authenticate` (`apps/public-api/src/auth/authenticate`)

Stateless: it never reads the database. It returns the user id from the token. The
`requireUser` hook (`apps/public-api/src/auth/require-user`) calls it first and only then asks
`userExists` (core `modules/auth`), so a bad token never costs a query.

```
 Authorization header
   | must match /^Bearer (\S+)$/i       scheme any case, exactly one space,
   |                                    token without whitespace
   |   no header, "Bearer", two spaces, tab, trailing space, "Basic ..." -> 401
   v
 verifyAccessToken(JWT_SECRET, token, now)      (auth/access-token)
   | alg must be HS256; typ must equal JWT case-insensitively (application/jwt
   |   is also accepted); other typ values (e.g. at+jwt) are rejected
   | sub, iat, exp all present; extra header fields and claims are ignored;
   |   nbf is enforced if present
   | signature valid with the UTF-8 bytes of JWT_SECRET
   | not expired, iat not in the future, token age <= 900 s  (jose maxTokenAge)
   | exp - iat <= 900 s           (jose does not check this, so it is checked here)
   | sub is a canonical positive integer string, 1..2147483647
   v
 userId
```

Every failure gives the same response, so the client cannot learn the reason:

```
 401  www-authenticate: Bearer   content-type: application/problem+json
 { "type": "about:blank", "title": "Unauthorized", "status": 401,
   "code": "UNAUTHORIZED", "detail": "Authentication required",
   "instance": "/orders", "requestId": "..." }
```

A valid token whose user no longer exists gets exactly this response too.
The other 401s of this API (`INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`,
`REFRESH_TOKEN_REUSED`) are domain errors and carry **no** `www-authenticate` header
(tested in `auth/authenticate/index.test.ts`, "domain 401 regression").

### Request rules shared by several endpoints

- **Ids in the path** (`StrictIdParam`): a canonical positive integer, `^[1-9][0-9]*$`, at most
  2147483647. `0`, `01`, `-1`, `1e1`, `abc`, `2147483648` all give 400 `VALIDATION_FAILED` at path `["id"]`.
- **Unknown body fields** are dropped silently (Zod objects strip them). A client cannot set
  `userId`, `unitPriceMinor` or `totalMinor`.

### The error handler (`packages/core/src/platform/http/errors`)

Classifiers run in this order; the first match wins:

| Thrown                                                                              | Status                     | `code`                                                                                | `details`                                                                                      |
| ----------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `DomainError`                                                                       | from `DOMAIN_ERROR_STATUS` | the error's code                                                                      | always present: the error's context, or `{}`                                                   |
| `RequestValidationError` (from `parseRequest`)                                      | 400                        | `VALIDATION_FAILED`                                                                   | `{ issues: [{ path, message }] }`                                                              |
| `UnauthorizedError`                                                                 | 401                        | `UNAUTHORIZED`                                                                        | none (`detail` is "Authentication required"); `www-authenticate` if a challenge is set         |
| `RateLimitedError` (the rate limiter)                                               | 429                        | `RATE_LIMITED`                                                                        | none (`detail` is "Rate limit exceeded"); `Retry-After` and `X-RateLimit-*` set by the limiter |
| Fastify's own `FST_*` error with a 4xx status                                       | that status                | from the status phrase (`BAD_REQUEST`, `UNSUPPORTED_MEDIA_TYPE`, `PAYLOAD_TOO_LARGE`) | none (`detail` is Fastify's message)                                                           |
| the database is unavailable (`isDatabaseUnavailable`, `platform/db/db-unavailable`) | 503                        | `SERVICE_UNAVAILABLE`                                                                 | none; `detail` is "Database unavailable", header `Retry-After: 1`                              |
| anything else (including a raw `ZodError`)                                          | 500                        | `INTERNAL`                                                                            | none, and no `detail` either; message and stack are only logged                                |

Domain statuses used by this app: `NOT_FOUND` 404, `UNKNOWN_PRODUCTS` 422,
`IDEMPOTENCY_CONFLICT` 409, `EMAIL_TAKEN` 409, `INVALID_CREDENTIALS` 401,
`INVALID_REFRESH_TOKEN` 401, `REFRESH_TOKEN_REUSED` 401, `INVALID_CURSOR` 400.

The body is always `{ type: "about:blank", title, status, code, detail?, instance, requestId,
details? }`; `instance` is the path without the query string. Domain errors always carry
`details` and `detail` (their message); it is `{}` when there is no context (`EMAIL_TAKEN`,
`INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_REUSED`, `IDEMPOTENCY_CONFLICT`,
`INVALID_CURSOR`), `{ entity }` for `NOT_FOUND`, `{ productIds }` for `UNKNOWN_PRODUCTS`.
`VALIDATION_FAILED` carries `details.issues`. `UNAUTHORIZED`, `RATE_LIMITED`, framework errors, 503 and 500 have no
`details`, and a 500 has no `detail`. 4xx are logged at `info`, 5xx at
`error` with the stack. Every log line of a request carries `requestId`.

"Database unavailable" means the request may succeed when retried, so it is not a bug (F22). The list is complete for
Prisma 7.10 with `@prisma/adapter-pg` (shapes captured from live failures and pinned by
`packages/core/src/testing/db/db-failures`): P1001 (refused connection, unknown host), P1017 (connection reset), P1008
(socket timeout), P2037 (Postgres refused the session: too many clients, 53300), Postgres errors of SQLSTATE 57P01
(backend terminated by an administrator or a fast shutdown), 57P02 (crash shutdown), 57P03 (the server is starting up)
and 57014 unless it reads "canceling statement due to user request" (a statement canceled at `statement_timeout` says
"canceling statement due to statement timeout"; a `pg_cancel_backend` cancel says "due to user request" and stays 500; a
text in another `lc_messages` locale is taken for a timeout, so an unknown locale errs toward 503, and the deploy notes
require `lc_messages` C or `en_*`), which a model query reports as P2039 and a raw query as P2010; a P2010 raw-query
error whose driver error is one of the above; P2028 only with "Unable to start a transaction in the given time" (full
pool); and the plain node-postgres errors the adapter passes through, matched by exact text and only as a plain `Error`:
"timeout exceeded when trying to connect" (pool slot wait), "Connection terminated due to connection timeout" and
"Connection terminated unexpectedly". Constraint violations, P2025, other P2028 (an expired transaction), other
SQLSTATEs and validation errors stay 500. A statement timeout is a 503 because the database was too slow or a lock was
held too long, not because the request is wrong: the canceled statement and its transaction are rolled back, so a retry
is safe and may pass (pinned end to end by `apps/public-api/src/routes/orders/tests/statement-timeout.test.ts`). The
predicate (`isDatabaseUnavailable`, `packages/core/src/platform/db/db-unavailable`) recognizes Prisma's error by its
`name` and `code` instead of `instanceof`, so `@orders/core/http` never loads the Prisma runtime
(`packages/core/src/http.test.ts` guards that). The client gets a fixed `detail` (the driver message names the host and
port); the original error is logged at `error` (`Unhandled error`). The error line of a statement canceled at
`statement_timeout` also carries `dbFailure: 'statement_timeout'` (`DB_FAILURE_STATEMENT_TIMEOUT`,
`packages/core/src/platform/http/errors/error-handler`), so a query that is always slow, or a lock held too long, stands
apart from an unreachable database in the logs. `Retry-After` is 1 s (`DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS`), short
on purpose: a refused connection (closed port, Postgres restarting) fails at once and is often gone a second later, and
taking an instance out of rotation is the job of `/ready`, not of the client's back-off. A 503 for a full pool comes
only after the client has already waited `DATABASE_CONNECT_TIMEOUT_MS` (3 s) for a slot.

A 503 does not always mean nothing happened. When the connection is lost after the server received `COMMIT` but before
the client read the answer, the write may have been committed: the outcome is unknown. Retrying a write that is not
idempotent can then apply it twice. `POST /orders` is protected by its `Idempotency-Key`: the retry returns the order
the first attempt created. `POST /auth/register` is not, but a retry after a committed first attempt gets 409
`EMAIL_TAKEN` instead of a second user. private-api's `POST /products` takes an optional `Idempotency-Key`; only a
client that does not send it can create a duplicate product by retrying after an unknown outcome. The cache stays
fail-soft: Redis down alone changes nothing.

---

## 4. Endpoints

The Writes lines leave out the rate-limit counter (`orders:rate-limit:<bucket>:<ip>`) that every limited request
increments.

Every endpoint below is also described in the OpenAPI 3.1 document of this app: Swagger UI on `GET /docs` and the JSON
on `GET /openapi.json`, both open (no token), plus the committed copy `apps/public-api/openapi.json` (`pnpm
openapi:update` regenerates it). The document is built in `src/routes/operations` from the Zod schemas the handlers
parse with; `app.ts` registers `docsRoutes` from `@orders/core/http`. Swagger UI is served from its package files only,
under a content security policy that allows only same-origin scripts and connections, and writes nothing at runtime (the
image runs read-only).

### 4.1 `POST /auth/register`

**Auth:** no.

**Input** (body, `RegisterRequest` in `packages/contracts/src/auth`):

| Field      | Rule                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `email`    | trimmed, lower-cased, then must be a valid email of at most `MAX_EMAIL_LENGTH` (254, RFC 5321) characters         |
| `name`     | trimmed, 1..`MAX_USER_NAME_LENGTH` (200) characters                                                               |
| `password` | NFC-normalized, then 12..128 UTF-16 code units (an emoji counts 2), not trimmed; the NFC form is what gets hashed |

On registration no field may hold a C0 control character (U+0000..U+001F), DEL (U+007F) or a lone surrogate (`plainText`
in `packages/contracts/src/shared/text`). PostgreSQL `text` cannot store U+0000, so such a name used to reach the INSERT
and answer 500; the length bound on `email` keeps its unique-index entry under PostgreSQL's btree row limit.

**Flow**

```
 route register (routes/auth)
   | parseRequest(RegisterRequest, body)               -> 400 VALIDATION_FAILED
   v
 registerUserWithSession (core modules/auth/services/auth)
   | hashPassword: argon2id, library defaults (outside the transaction)
   | one transaction:
   |   userRepository.create  INSERT users
   |   startTokenFamily: new family (random UUID), expires now + 30 days
   |     INSERT refresh_tokens (only the SHA-256 of the token is stored)
   |   any failure rolls back both rows               -> 500 INTERNAL
   |   unique violation on email -> EmailTakenError    -> 409 EMAIL_TAKEN
   v
 route: signAccessToken: HS256, 15 min
   v
 201 TokenResponse
 { accessToken, tokenType: "Bearer", expiresIn: 900, refreshToken, refreshExpiresAt }
```

**Responses**

| Status | `code`              | When                                                                                                                                                                                                                                    |
| ------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 201    | -                   | user created, tokens issued                                                                                                                                                                                                             |
| 400    | `VALIDATION_FAILED` | bad email or over 254, name empty after trim or > 200, password < 12 or > 128 after NFC, a control character or lone surrogate in any field, missing field, no body at all (an empty body with `application/json` is 400 `BAD_REQUEST`) |
| 409    | `EMAIL_TAKEN`       | email already registered (compared after lower-casing), including the loser of two concurrent registrations                                                                                                                             |
| plus   | -                   | the common errors of section 3 (400 `BAD_REQUEST`, 413, 415, 429 `RATE_LIMITED`, 503 `SERVICE_UNAVAILABLE`, 500 `INTERNAL`)                                                                                                             |

**Writes:** one `users` row and one `refresh_tokens` row, committed together or not at all. No Redis.

**Why it works this way**

- The email is normalized by the contract, so `Anna@Example.COM` and `anna@example.com` are the
  same account; the unique index on `users.email` enforces it, also under a race.
- The user and the first refresh token share one transaction, so a failed token insert leaves no
  account behind and a retry with the same email succeeds. The password is hashed before the
  transaction opens, so the slow argon2 call does not hold a database connection.

### 4.2 `POST /auth/login`

**Auth:** no.

**Input** (`LoginRequest`): `email` (same normalization as register), `password` NFC-normalized,
then 1..128 UTF-16 code units (an emoji counts 2), not trimmed. The
12-unit minimum applies to new passwords only. Login applies neither the 254-character email limit nor the
plain-text rule of registration: the password is only verified and the email only looked up, never stored, and
accounts registered before those rules (a tab or line feed in the password, a longer email) must still log in.

**Flow**

```
 route login
   | parseRequest(LoginRequest, body)                  -> 400 VALIDATION_FAILED
   v
 verifyCredentials (core modules/auth/services/auth)
   | SELECT id, password_hash FROM users WHERE email = ?
   | argon2 verify against the stored hash, or against DUMMY_PASSWORD_HASH
   |   when the email is unknown (same cost either way); a stored hash argon2
   |   cannot decode (legacy marker) is also followed by a DUMMY_PASSWORD_HASH verify
   | unknown email or wrong password -> InvalidCredentialsError -> 401
   v
 issueTokens (apps/public-api/src/auth/issue-tokens)
   | issueRefreshToken: new family, expires now + 30 days
   |   FK violation (user deleted meanwhile) -> 401 INVALID_CREDENTIALS
   | signAccessToken: HS256, 15 min
   v
 200 TokenResponse
```

**Responses**

| Status | `code`                | When                                                                                                                                                                         |
| ------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | -                     | credentials match                                                                                                                                                            |
| 400    | `VALIDATION_FAILED`   | empty password, password > 128 after NFC, invalid email format                                                                                                               |
| 401    | `INVALID_CREDENTIALS` | unknown email, wrong password, a stored hash that cannot be decoded, or the user deleted before the refresh token was inserted. Bodies are identical apart from `requestId`. |
| plus   | -                     | the common errors of section 3 (400 `BAD_REQUEST`, 413, 415, 429 `RATE_LIMITED`, 503 `SERVICE_UNAVAILABLE`, 500 `INTERNAL`)                                                  |

**Writes:** one new `refresh_tokens` row (a new family). Every login starts its own family, so
two devices have independent sessions.

**Why:** the dummy hash makes a wrong email, and an account with an undecodable legacy hash, cost as much as a
wrong password, so response time does not reveal which emails are registered or which accounts are legacy.

### 4.3 `POST /auth/refresh`

**Auth:** no access token; the refresh token in the body is the credential.

**Input** (`RefreshRequest`): `refreshToken`, 1..512 characters.

**Flow**

```
 route refresh
   | parseRequest(RefreshRequest, body)                -> 400 VALIDATION_FAILED
   | now = deps.now()
   v
 rotateRefreshToken (core modules/auth/services/refresh-token)
   +---------------------------- one transaction ---------------------------------+
   | hash = sha256(token); find family_id by token_hash      none -> INVALID (401)|
   | pg_advisory_xact_lock(hashtextextended(family_id, 0))   family lock          |
   | SELECT ... FOR UPDATE on the token row                  row lock             |
   |                                                                              |
   | replaced_by_id set?  -> UPDATE all still-active tokens of the family         |
   |                         SET revoked_at = now; return REUSED                  |
   | revoked or now >= expires_at? -> InvalidRefreshTokenError                    |
   | else: INSERT new token (same user, family, expires_at)                       |
   |       UPDATE old SET revoked_at = now, replaced_by_id = new.id               |
   +-------------------------------------------------------------- commit --------+
   | REUSED -> throw RefreshTokenReusedError (after commit)    -> 401
   v
 signAccessToken(userId, now)
   v
 200 TokenResponse (refreshExpiresAt = the family's original expiry)
```

**Responses**

| Status | `code`                  | When                                                                                                                                                                                                                                                                       |
| ------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | -                       | the token was active; a new pair is issued                                                                                                                                                                                                                                 |
| 400    | `VALIDATION_FAILED`     | empty token or longer than 512                                                                                                                                                                                                                                             |
| 401    | `REFRESH_TOKEN_REUSED`  | the token was already rotated; the whole family is now revoked                                                                                                                                                                                                             |
| 401    | `INVALID_REFRESH_TOKEN` | unknown token; a token that was never rotated and is revoked (logout or family revocation) or expired (`now >= expires_at`); or the user was deleted (its tokens cascade away). A token that was rotated always gives `REFRESH_TOKEN_REUSED`, even after logout or expiry. |
| plus   | -                       | the common errors of section 3 (400 `BAD_REQUEST`, 413, 415, 429 `RATE_LIMITED`, 503 `SERVICE_UNAVAILABLE`, 500 `INTERNAL`)                                                                                                                                                |

**Writes:** `refresh_tokens`: one INSERT and one UPDATE on success; on reuse, an UPDATE of the
family's active rows. No Redis.

**Why it works this way**

- **Rotation.** Each refresh token works once. Using it marks it replaced and returns a new one.
- **Reuse detection.** A replaced token that comes back means two parties hold it, one of them
  probably a thief. The service cannot tell which, so it revokes the whole family and both must
  log in again. Reuse is checked before expiry because it is the stronger signal.
- **Why reuse is returned, not thrown, inside the transaction.** A thrown error would roll back
  the family revocation. The service returns a marker, lets the revocation commit, then throws.
- **Two concurrent refreshes with the same token.** The locks serialize them. The first rotates;
  the second sees `replaced_by_id` and revokes the family, including the token the first just got.
  Result: one 200, one 401 `REFRESH_TOKEN_REUSED`, and the session is gone (tested).
- **The expiry never moves.** A session lives at most 30 days after login, however often it
  refreshes.

### 4.4 `POST /auth/logout`

**Auth:** no access token; the refresh token in the body is the credential.

**Input** (`LogoutRequest`): `refreshToken`, 1..512 characters.

**Flow**

```
 route logout
   | parseRequest(LogoutRequest, body)                 -> 400 VALIDATION_FAILED
   v
 revokeRefreshToken
   +------------------- one transaction -------------------+
   | find + family lock + row lock (same as refresh)       |
   | unknown token -> do nothing                           |
   | else UPDATE family tokens with revoked_at IS NULL     |
   |      SET revoked_at = now                             |
   +------------------------------------------- commit ----+
   v
 204, empty body
```

**Responses**

| Status | `code`              | When                                                                                                                        |
| ------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 204    | -                   | always for a well-formed token: active, already revoked, rotated, or unknown                                                |
| 400    | `VALIDATION_FAILED` | empty token or longer than 512                                                                                              |
| plus   | -                   | the common errors of section 3 (400 `BAD_REQUEST`, 413, 415, 429 `RATE_LIMITED`, 503 `SERVICE_UNAVAILABLE`, 500 `INTERNAL`) |

**Writes:** `refresh_tokens.revoked_at` on the family's still-active rows. Earlier revocation
times are kept.

**Why**

- An unknown token still gives 204, so logout reveals nothing about which tokens exist.
- Logout with an old, already rotated token of the family also ends the session.
- The family lock serializes logout with a concurrent refresh, so no new token outlives logout.
- Logout does **not** invalidate access tokens already issued. They stay valid until `exp`
  (at most 15 minutes; tested).

### 4.5 `GET /products`

**Auth:** no. An `Authorization` header is ignored, even a garbage one.

**Input:** none. The query string is not read.

**Flow**

```
 route list (routes/products)
   v
 cachedProductList -> readThrough(key = orders:v1:products:list, TTL 60 s)
   | MGET generation, list
   |   Redis error -> warn "cache unavailable" (op: read) -> load from DB, return
   |   hit and valid JSON of ProductDto[] -> return it
   |   miss (or corrupt entry: warn, DEL) -> load
   v
 load: listProducts -> SELECT id, name, price_minor, created_at, updated_at FROM products ORDER BY id ASC -> toProductDto
   | store with the Lua compare-and-set (only if generation unchanged), EX 60
   v
 200 ProductDto[]   [{ id, name, priceMinor, createdAt, updatedAt }]
```

**Responses:** 200 (an empty catalog is `[]`), or 429 `RATE_LIMITED` over the limit. An unavailable database is a 503
`SERVICE_UNAVAILABLE` with `Retry-After: 1`; any other database failure a 500 `INTERNAL`.

**Writes:** no tables. Redis: `orders:v1:products:list` on a miss.

**Why:** the whole catalog is one list, with no paging. See section 5 for the cache.

### 4.6 `GET /products/:id`

**Auth:** no.

**Input:** `id` path parameter, `StrictIdParam` (see section 3).

**Flow**

```
 route getById
   | parseRequest(StrictIdParam, params)     -> 400 (Redis is not touched)
   v
 cachedProduct -> readThrough(key = orders:v1:products:<id>, TTL 60 s)
   | hit -> return
   | miss -> getProduct: SELECT ... WHERE id = ?
   |           none -> NotFoundError('product')  -> 404, nothing cached
   |         toProductDto -> compare-and-set store, EX 60
   v
 200 ProductDto
```

**Responses**

| Status | `code`                                        | When                                                           |
| ------ | --------------------------------------------- | -------------------------------------------------------------- |
| 200    | -                                             | product exists (from cache or DB)                              |
| 400    | `VALIDATION_FAILED`                           | id not canonical or above int4                                 |
| 404    | `NOT_FOUND`, `details: { entity: "product" }` | no such product                                                |
| 500    | `INTERNAL`                                    | anything unexpected                                            |
| 503    | `SERVICE_UNAVAILABLE`                         | a cache miss and the database is unavailable; `Retry-After: 1` |

**Writes:** Redis `orders:v1:products:<id>` on a miss. A 404 is not cached, so a product created
later shows up on the next request.

### 4.7 `POST /orders`

**Auth:** yes.

**Input**

| Where  | Field               | Rule                                                                                                     |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------------- |
| header | `Idempotency-Key`   | required, 1..`MAX_IDEMPOTENCY_KEY_LENGTH` (200) characters, printable ASCII `\x21-\x7E` only (no spaces) |
| body   | `items`             | array of 1..`MAX_ORDER_ITEMS` (50) lines                                                                 |
| body   | `items[].productId` | integer 1..`INT4_MAX` (2147483647)                                                                       |
| body   | `items[].quantity`  | integer 1..`MAX_ORDER_QUANTITY` (10000)                                                                  |
| body   | `items` (summed)    | quantities of one `productId` summed over its lines: at most `MAX_ORDER_QUANTITY` (10000)                |

Checks run in order: token and user (in the hook, before body parsing), then the header, then
the body. If both the header and the body are wrong, only the header issue is reported. Prices,
totals and `userId` in the body are ignored. The summed-quantity check runs only when every line and
the array size are valid, so it adds one `custom` issue at `["items"]` and never stacks on a per-line
issue.

The database repeats the bound on the merged row: `order_items_quantity_max_check CHECK (quantity <= 10000) NOT VALID`
(migration `20261212190000_order_item_quantity_max`, re-synced by `20261213120000_order_item_quantity_max_not_valid`;
`NOT VALID` checks every new line but keeps lines stored before the limit, so the migration never fails on existing data
and old orders stay readable); `packages/core/src/seams/contracts/index.test.ts` checks that the CHECK and
`MAX_ORDER_QUANTITY` agree.

**Flow**

```
 route create (routes/orders)
   | requireUser hook: token, then user exists     -> 401 UNAUTHORIZED
   | (Fastify body parsing)                        -> 415 / 400 BAD_REQUEST / 413
   | parseRequest(IdempotencyKeyHeader, headers)   -> 400 at ["idempotency-key"]
   | parseRequest(CreateOrderRequest, body)        -> 400 VALIDATION_FAILED
   v
 createOrder (core modules/orders/services/order)
   | mergeOrderItems: same productId -> one line, quantities summed, sorted by id
   | requestHash = sha256(JSON of [{productId, quantity}] sorted)
   |
   | +------------------------------ one transaction ------------------------------+
   | | order with (user_id, key)?                                                  |
   | |   yes, same hash      -> re-read that order -> replayed = true              |
   | |   yes, other hash     -> IdempotencyConflictError              -> 409       |
   | |   no:                                                                       |
   | |     user exists?          no -> NotFoundError('user') -> route makes 401    |
   | |       (only a user deleted between the hook and this check)                 |
   | |     SELECT id, price_minor FROM products WHERE id IN (...)                  |
   | |       any missing         -> UnknownProductsError(all missing) -> 422       |
   | |     INSERT orders + order_items (current prices) + history null->CREATED    |
   | |       orders_user_id_fkey fails (user deleted since the check)              |
   | |                           -> NotFoundError('user') -> route makes 401       |
   | |     re-read the order (items, total summed in SQL)                          |
   | |     INSERT outbox_events 'order.created' {orderId,userId,totalMinor,items}  |
   | +--------------------------------------------------------------- commit ------+
   |
   | unique violation on (user_id, idempotency_key)?   (a parallel request won)
   |   -> read the winner's order outside the transaction, same hash rule:
   |      same -> replayed = true     other -> 409     not found -> rethrow (500)
   v
 toOrderDto -> 201 (new) or 200 (replayed)
 { id, userId, status, createdAt,
   items: [{ productId, quantity, unitPriceMinor }], totalMinor }
```

**Responses**

| Status          | `code`                                               | When                                                                                                                                                                                                                                                                                                                                                                        |
| --------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200             | -                                                    | same key, same items (after merging): the stored order, no new rows                                                                                                                                                                                                                                                                                                         |
| 201             | -                                                    | new order created                                                                                                                                                                                                                                                                                                                                                           |
| 400             | `VALIDATION_FAILED`                                  | key missing, empty, > `MAX_IDEMPOTENCY_KEY_LENGTH`, with a space or non-ASCII; items empty or > `MAX_ORDER_ITEMS`; quantity 0, negative, fractional or > `MAX_ORDER_QUANTITY`; quantities of one productId summing to > `MAX_ORDER_QUANTITY` (one issue at `["items"]`); productId 0 or > int4; no body at all (an empty body with `application/json` is 400 `BAD_REQUEST`) |
| 400 / 413 / 415 | framework codes                                      | broken JSON, body > 1 MiB, wrong content type (after the token check)                                                                                                                                                                                                                                                                                                       |
| 401             | `UNAUTHORIZED` + `www-authenticate: Bearer`          | no or bad token; or the token's user no longer exists                                                                                                                                                                                                                                                                                                                       |
| 409             | `IDEMPOTENCY_CONFLICT`                               | same key, different items; also the loser of two parallel requests with one key and different bodies                                                                                                                                                                                                                                                                        |
| 422             | `UNKNOWN_PRODUCTS`, `details: { productIds: [...] }` | one or more products do not exist; every missing id, ascending                                                                                                                                                                                                                                                                                                              |
| 500             | `INTERNAL`                                           | anything unexpected                                                                                                                                                                                                                                                                                                                                                         |
| 503             | `SERVICE_UNAVAILABLE`                                | the database is unavailable (unreachable, connection lost, refused or terminated session, pool full); `Retry-After: 1`                                                                                                                                                                                                                                                      |

**Writes** (all in one transaction, or none): `orders` (with `idempotency_key`, `request_hash`),
`order_items` (one per distinct product, with `unit_price_minor` copied from `products`),
`order_status_history` (`null -> CREATED`), `outbox_events` (`order.created`). No Redis.

**Why it works this way**

- **Idempotency.** A client that times out can resend the same request with the same key. It
  gets the same order back (200) instead of a second order. The key is scoped per user: another
  user with the same key gets their own order.
- **The hash is taken after merging.** `[{A,2},{A,3}]` and `[{A,5}]` are the same request.
- **Parallel duplicates.** Five identical requests at once give one 201 and four 200s (tested).
  The losers' inserts fail on `UNIQUE(user_id, idempotency_key)`, which aborts their transaction,
  so the winner's order is read again in a fresh query.
- **A replay returns the order as it is now**, not as it was. If the back office has confirmed it
  meanwhile, the 200 shows `CONFIRMED`.
- **Prices come from the database** and are frozen in `order_items`; a later price change does
  not touch the order.
- **Why a deleted user gets 401, not 404.** The token is valid, but its subject is gone. That is a
  credential problem, so the hook answers the same 401 as a bad token. The route still turns
  `NotFoundError('user')` from `createOrder` into that 401 for a user deleted after the hook ran.
  The existence check is a plain read, so a user deleted after it is caught by the foreign-key check of the
  orders INSERT: `createOrder` maps that violation (`orders_user_id_fkey` only; a product deleted meanwhile still
  fails as before) to the same `NotFoundError('user')`.
  `users` rows with orders cannot be deleted (`orders.user_id` is `ON DELETE RESTRICT`), so this
  only happens for a user who had no orders.

### 4.8 `GET /orders`

**Auth:** yes.

**Input** (query, `StrictPageQuery`):

| Field    | Rule                                                                                                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limit`  | optional, default `DEFAULT_PAGE_LIMIT` (20); canonical integer 1..`MAX_PAGE_LIMIT` (100) (`05`, `1e1`, `0x10`, `-1`, empty, repeated all give 400) |
| `cursor` | optional, 1..`MAX_CURSOR_LENGTH` (500) characters, opaque value from a previous `nextCursor`                                                       |

**Flow**

```
 route list
   | requireUser hook: token, then user exists     -> 401
   | parseRequest(StrictPageQuery, query)          -> 400 VALIDATION_FAILED
   v
 listUserOrders -> orderReadRepository.findPage({ userId })
   | cursor? decodeCursor: canonical base64url -> JSON { createdAt, id }
   |         createdAt "YYYY-MM-DDTHH:MM:SS.ffffffZ" (a real date), id 1..int4
   |         anything else -> InvalidCursorError                 -> 400 INVALID_CURSOR
   | SELECT orders WHERE user_id = ? [AND (created_at, id) < (cursor)]
   |   ORDER BY created_at DESC, id DESC  LIMIT limit + 1
   | SELECT order_items for those orders (sorted by product_id)
   | got limit + 1 rows? -> nextCursor = position of row number `limit`
   v
 200 { items: OrderDto[], nextCursor: string | null }
```

**Responses**

| Status    | `code`                                      | When                                                                             |
| --------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| 200       | -                                           | a page, possibly `{ items: [], nextCursor: null }`                               |
| 400       | `VALIDATION_FAILED`                         | bad `limit`, empty or too long `cursor`                                          |
| 400       | `INVALID_CURSOR`                            | a cursor this API could not have produced                                        |
| 401       | `UNAUTHORIZED` + `www-authenticate: Bearer` | no or bad token, or the token's user no longer exists (checked before the query) |
| 503 / 500 | `SERVICE_UNAVAILABLE` / `INTERNAL`          | as in section 3 (503 with `Retry-After: 1`)                                      |

**Writes:** none.

**Why it works this way (cursor pagination)**

- **Keyset, not offset.** The page is "orders older than this position". New orders arriving
  while the client pages do not shift pages or cause duplicates.
- **`id` breaks ties.** Orders with equal `created_at` are ordered by `id DESC`, so none are
  skipped (tested with four equal timestamps, page size 1).
- **Microseconds.** Postgres stores `created_at` with microseconds and a JS `Date` only has
  milliseconds. The cursor carries the timestamp as a string made in SQL, compared in SQL, so
  orders created within the same millisecond are not lost.
- **`nextCursor` is null when there is no next page**, even when the last page is exactly full;
  the extra (`limit + 1`) row tells.
- **A cursor is only a position.** The `user_id` filter is always applied, so a cursor built from
  another user's order cannot show their orders.

### 4.9 `GET /orders/:id`

**Auth:** yes.

**Input:** `id` path parameter, `StrictIdParam`.

**Flow**

```
 route getById
   | requireUser hook (token, user exists) -> 401
   | parseRequest(StrictIdParam, params)   -> 400
   v
 getOrder -> SELECT ... WHERE o.id = ? AND o.user_id = ?  (+ items, SQL total)
   | none -> NotFoundError('order')       -> 404
   v
 200 OrderDto
```

**Responses**

| Status    | `code`                                      | When                                                  |
| --------- | ------------------------------------------- | ----------------------------------------------------- |
| 200       | -                                           | the order exists and belongs to the caller            |
| 400       | `VALIDATION_FAILED`                         | bad id                                                |
| 401       | `UNAUTHORIZED` + `www-authenticate: Bearer` | no or bad token, or the token's user no longer exists |
| 404       | `NOT_FOUND`, `details: { entity: "order" }` | no such order, **or another user's order**            |
| 503 / 500 | `SERVICE_UNAVAILABLE` / `INTERNAL`          | as in section 3 (503 with `Retry-After: 1`)           |

**Writes:** none.

**Why another user's order is a 404.** The query filters by owner, so "not yours" and "does not
exist" are the same empty result and the same body. A 403 would confirm that the id exists.

### 4.10 `GET /orders/:id/history`

**Auth:** yes.

**Input:** `id` path parameter, `StrictIdParam`.

**Flow**

```
 route getHistory
   | requireUser hook (token, user exists) -> 401
   | parseRequest(StrictIdParam, params)   -> 400
   v
 getOrderStatusHistory (core modules/orders/services/order-status)
   | SELECT id FROM orders WHERE id = ? AND user_id = ?    none -> 404
   | SELECT from_status, to_status, changed_at FROM order_status_history
   |   WHERE order_id = ? ORDER BY changed_at, id
   v
 200 [{ fromStatus, toStatus, changedAt }]
     first entry: { fromStatus: null, toStatus: "CREATED" }
```

**Responses:** same table as `GET /orders/:id`. The list is not paginated. It has at most three
entries, since `SHIPPED` is final.

**Writes:** none. The two queries do not share a transaction.

---

## 5. Product caching in this app

public-api only **reads** the cache. Invalidation lives in private-api (after a product write)
and the worker (on `product.price_changed` and `product.created`); see section 6 of the system walkthrough.

| Key                               | Holds                                                           | Written by public-api                                 |
| --------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------- |
| `orders:v1:products:list`         | JSON `ProductDto[]`                                             | on a list miss, `EX 60`                               |
| `orders:v1:products:<id>`         | JSON `ProductDto`                                               | on a product miss, `EX 60`                            |
| `orders:v1:products:generation`   | random UUID, replaced on every invalidation                     | never; only read                                      |
| `orders:rate-limit:<bucket>:<ip>` | a request count, not part of the cache (section 3, Rate limits) | on every limited request, `PEXPIRE` 60 s on the first |

`v1` is the format version of the cached value; bump it when `ProductDto` changes.

```
 readThrough(key, schema, ttl = 60 s, load)          (core modules/catalog/cache)
   |
   | MGET generation, key        -- Redis error? --> warn "cache unavailable" op=read
   |   (absent generation = "")                       return load()   (no write attempt)
   v
 entry present?
   | yes: JSON.parse + Zod schema
   |        ok      -> return cached value
   |        corrupt -> warn "cache entry invalid", DEL key, treat as miss
   v
 miss: value = load()            (throws -> error propagates, e.g. 404; nothing stored)
   | EVAL Lua:  if GET generation == generation read above
   |              then SET key value EX 60
   |            (Redis error -> warn op=write, value still returned)
   v
 return value
```

- **Why the generation.** A reader that loaded an old price must not store it after an
  invalidation has run. Every invalidation writes a fresh generation, so the reader's
  compare-and-set fails and the stale value is dropped.
- **Staleness bound.** If an invalidation is lost, a cached entry is at most 60 seconds old.
- **Redis down.** The client does not queue or retry, and commands time out after 200 ms. Each
  product request logs one warning with the request id and answers from Postgres. Nothing fails
  and nothing is written (tested with an unreachable Redis and with a client disconnected
  mid-life).
- **The contract with the writers.** The keys and the generation of `@orders/core`
  (`productKey`, `productListKey`, `CATALOG_GENERATION_KEY`) are all public-api shares with
  private-api and the worker; no app imports another. `src/routes/products/tests/cache-contract.test.ts`
  sets up by hand the state a write leaves (keys deleted, new generation token) and asserts that a
  stale entry under the key is served, a deleted key is reloaded and stored again, and a value loaded
  while the generation changed is not stored. private-api's `src/routes/products/tests/cache-contract.test.ts`
  asserts that its writes leave exactly that state.

---

## 6. Tokens

### Access token (JWT)

| Property   | Value                                                                                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Algorithm  | HS256 only (HS512 and `alg: none` are rejected)                                                                                                                                                                                              |
| Header     | signed with exactly `{ alg: "HS256", typ: "JWT" }`. On verify: alg must be HS256; typ must equal JWT case-insensitively (`application/jwt` is also accepted); other typ values (e.g. `at+jwt`) are rejected; extra header fields are ignored |
| Claims     | signed with exactly `{ sub, iat, exp }`: `sub` (user id as a string), `iat` (seconds, floored), `exp = iat + 900`. On verify: extra claims are ignored; `nbf` is enforced if present                                                         |
| Key        | UTF-8 bytes of `JWT_SECRET`                                                                                                                                                                                                                  |
| TTL        | 900 s; valid until `iat + 899`, rejected at `iat + 900`                                                                                                                                                                                      |
| Revocation | none for logout: the token itself is stateless and logout does not end it early. After user deletion every `/orders*` route answers 401: the `requireUser` hook checks that the user still exists on each request                            |

```
 register / login / refresh
   | signAccessToken(userId, now)
   v
 client sends "Authorization: Bearer <jwt>" on /orders*
   | verifyAccessToken: signature, alg, typ, claims, age, lifetime, sub
   v
 valid for 15 minutes ---- then any /orders* call -> 401 -> client calls /auth/refresh
```

### Refresh token family

A refresh token is 32 random bytes, base64url (43 characters). Only its SHA-256 is stored. A
family is one login; it has one absolute expiry, 30 days after login.

```
 login / register
   |  INSERT R1 (family F, expires_at = login + 30 d)
   v
 R1 active
   |  POST /auth/refresh R1
   |    INSERT R2 (family F, same expires_at); R1.revoked_at = now, R1.replaced_by = R2
   v
 R2 active
   |
   |  POST /auth/refresh R2 -> R3, and so on (each rotation as above)
   |
   |  R1 presented again (stolen copy, or a duplicate request)
   |    -> revoke every active token of F -> 401 REFRESH_TOKEN_REUSED
   |    -> the token that was active (R2) now fails: 401 INVALID_REFRESH_TOKEN
   |    -> any already-rotated token (R1) keeps answering 401 REFRESH_TOKEN_REUSED
   |
   |  POST /auth/logout with ANY token of F (active or old)
   |    -> revoke every active token of F -> 204
   |
   |  now >= expires_at -> the active token gives 401 INVALID_REFRESH_TOKEN
   |                       (a rotated one still gives REFRESH_TOKEN_REUSED);
   |                       the user must log in again
   v
 family ended
```

- Families are independent: revoking one (reuse or logout) leaves the user's other logins alive.
- All changes to one family run under its advisory lock, then the row lock, always in that order,
  so rotation, reuse and logout cannot deadlock or race.
- Deleting a user cascades to its `refresh_tokens`, so its refresh tokens then give
  `INVALID_REFRESH_TOKEN`.

---

## 7. Where to look in the code

Routes are in `apps/public-api/src/routes/`; services in `packages/core/src/modules/`.

| Endpoint                  | Route file                                                                 | Core service                                                                                        | Test file                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/register`     | `routes/auth/index.ts`                                                     | `auth/services/auth` `registerUserWithSession` (+ `auth/services/refresh-token` `startTokenFamily`) | `routes/auth/index.test.ts`, core `auth/services/auth/tests/register-with-session.test.ts`                             |
| `POST /auth/login`        | `routes/auth/index.ts` (+ `auth/issue-tokens`)                             | `auth/services/auth` `verifyCredentials`, `auth/services/refresh-token` `issueRefreshToken`         | `routes/auth/index.test.ts`                                                                                            |
| `POST /auth/refresh`      | `routes/auth/index.ts`                                                     | `auth/services/refresh-token` `rotateRefreshToken`                                                  | `routes/auth/index.test.ts`                                                                                            |
| `POST /auth/logout`       | `routes/auth/index.ts`                                                     | `auth/services/refresh-token` `revokeRefreshToken`                                                  | `routes/auth/index.test.ts`                                                                                            |
| `GET /products`           | `routes/products/index.ts`                                                 | `catalog/services/catalog` `listProducts`, `catalog/cache/catalog` `cachedProductList`              | `routes/products/index.test.ts`, `routes/products/tests/cache.test.ts`, `routes/products/tests/cache-contract.test.ts` |
| `GET /products/:id`       | `routes/products/index.ts`                                                 | `catalog/services/catalog` `getProduct`, `catalog/cache/catalog` `cachedProduct`                    | `routes/products/index.test.ts`, `routes/products/tests/cache.test.ts`, `routes/products/tests/cache-contract.test.ts` |
| `POST /orders`            | `routes/orders/index.ts` (+ `IdempotencyKeyHeader` of `@orders/contracts`) | `orders/services/order` `createOrder`                                                               | `routes/orders/tests/create.test.ts`                                                                                   |
| `GET /orders`             | `routes/orders/index.ts`                                                   | `orders/services/order` `listUserOrders`                                                            | `routes/orders/tests/read.test.ts`                                                                                     |
| `GET /orders/:id`         | `routes/orders/index.ts`                                                   | `orders/services/order` `getOrder`                                                                  | `routes/orders/tests/read.test.ts`                                                                                     |
| `GET /orders/:id/history` | `routes/orders/index.ts`                                                   | `orders/services/order-status` `getOrderStatusHistory`                                              | `routes/orders/tests/read.test.ts`                                                                                     |

Cross-cutting:

| Concern                                      | File                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bearer check                                 | `apps/public-api/src/auth/authenticate` (tests next to it)                                                                                                                                                                                                                                                                                                                               |
| `/orders*` guard (token, then user exists)   | `apps/public-api/src/auth/require-user`, wired in `apps/public-api/src/app.ts`; tests in `routes/orders/tests/auth.test.ts`, `routes/orders/tests/unreachable-db.test.ts`, `routes/orders/tests/user-deleted-mid-request.test.ts` (user deleted after the hook, before the insert, and during the insert's foreign-key check), `app.test.ts` (every `/orders*` route requires the token) |
| User id for the handler                      | `apps/public-api/src/auth/request-user` (`rememberUser`, `authenticatedUser`)                                                                                                                                                                                                                                                                                                            |
| User still exists                            | `packages/core/src/modules/auth/services/user-exists` (`userExists`)                                                                                                                                                                                                                                                                                                                     |
| JWT sign / verify                            | `apps/public-api/src/auth/access-token`                                                                                                                                                                                                                                                                                                                                                  |
| Env                                          | `apps/public-api/src/config`, `packages/core/src/platform/process/env`                                                                                                                                                                                                                                                                                                                   |
| Startup, shutdown                            | `apps/public-api/src/server.ts` (+ `server.test.ts`), `packages/core/src/platform/process/lifecycle`                                                                                                                                                                                                                                                                                     |
| Fastify app, request id, `/health`, `/ready` | `packages/core/src/platform/http/app`, pings in `packages/core/src/platform/{db/ping-database,cache/ping-cache}`                                                                                                                                                                                                                                                                         |
| Error mapping                                | `packages/core/src/platform/http/errors`                                                                                                                                                                                                                                                                                                                                                 |
| Request schemas                              | `packages/contracts/src`, `packages/core/src/platform/http/request`                                                                                                                                                                                                                                                                                                                      |
| Cursor                                       | `packages/core/src/shared/pagination/cursor`                                                                                                                                                                                                                                                                                                                                             |

---

## Decisions and known limits

What follows is decided behavior and its known limits:

- **Rate limits fail open.** While Redis is down nothing is counted, so `/auth/login` has no brute-force limit
  until it is back; one warning a minute says so. Pinned by `seams/rate-limit/index.test.ts`.
- **The count is per IP, not per account.** A password-spraying attacker with many addresses is not stopped by it.
- **A retried refresh ends the session.** A client that resends a refresh after a network timeout
  presents an already rotated token and loses the whole family. By design: a grace window would weaken the theft
  detection. Pinned by `routes/auth/index.test.ts`, "answers 401 REFRESH_TOKEN_REUSED for a replayed token
  and then revokes the whole family".
- **A 503 on a write may hide a commit.** See the end of section 3: `POST /orders` is safe to retry thanks to
  `Idempotency-Key`, `POST /auth/register` answers 409 on the retry.
