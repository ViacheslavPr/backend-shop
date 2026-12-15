# @orders/private-api

The back-office API. Internal tools call it with one shared API key. It owns the operator-only actions: creating
products, changing prices, reading any user's orders and moving orders through their statuses (the only place that
changes an order status). It has no users, no JWT and no product reads, and it never reads the product cache: after a
product write it invalidates the cache keys, and the outbox event it writes lets `apps/worker` invalidate them again.

## Endpoints

Port `3001` by default. Errors are `application/problem+json`. Each `GET` also answers `HEAD`, behind the same key.

| Method  | Path                  | Auth        | Purpose                                                                                                                                                                                                                            |
| ------- | --------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`  | `/products`           | `x-api-key` | create a product (writes `product.created` to the outbox); optional `Idempotency-Key`: a repeat with the same key and body answers `200` with the product created first, the same key with another body `409 IDEMPOTENCY_CONFLICT` |
| `PATCH` | `/products/:id/price` | `x-api-key` | change a product's price (writes `product.price_changed`)                                                                                                                                                                          |
| `GET`   | `/orders?status=`     | `x-api-key` | every user's orders in one status, cursor-paginated                                                                                                                                                                                |
| `GET`   | `/orders/:id`         | `x-api-key` | any user's order                                                                                                                                                                                                                   |
| `GET`   | `/orders/:id/history` | `x-api-key` | status history of any order                                                                                                                                                                                                        |
| `POST`  | `/orders/:id/status`  | `x-api-key` | move an order along the state machine (writes `order.status_changed`)                                                                                                                                                              |
| `GET`   | `/health`             | none        | liveness: always `200 {"status":"ok"}`, touches neither Postgres nor Redis                                                                                                                                                         |
| `GET`   | `/ready`              | none        | readiness: pings Postgres and Redis (see Operations)                                                                                                                                                                               |
| `GET`   | `/openapi.json`       | `x-api-key` | the OpenAPI 3.1 document of this API as JSON (no Swagger UI)                                                                                                                                                                       |

Every business route sits behind the key check; `/health`, `/ready` and the not-found handler do not. A request
without a valid `x-api-key` header gets `401` with `WWW-Authenticate: ApiKey header="x-api-key"`; a key sent as
`Authorization: Bearer` is refused. `GET /products` and `GET /products/:id` live in public-api and answer `404` here.
Request and response shapes are the Zod schemas in `@orders/contracts` (`packages/contracts/src`).

## API documentation

Every route except `GET /health` and `GET /openapi.json` (`UNDOCUMENTED_ROUTES` in `src/routes/operations`) is
described in an OpenAPI 3.1 document built from the same Zod schemas the handlers parse with
(`src/routes/operations`). It is served as JSON on `GET /openapi.json`, behind the same `x-api-key` check as the API it
describes (`401` without the key). There is no Swagger UI: a browser would not send the key. A copy is committed as
`apps/private-api/openapi.json`, so API changes show in PR diffs. After changing a route, a schema, its `.meta` or this
app's version, run `pnpm openapi:update` from the repository root and commit the file; the operations test fails while
the committed file differs from the generated and served document.

## Configuration

Read from the environment by `src/config/index.ts` (shared rules: `baseEnvShape` in
`packages/core/src/platform/process/env/env-schemas`). Every invalid variable is reported in one error on stderr, which
names the variable but never echoes its value, and the process exits 1 before anything is built.

| Variable              | Required | Default   | Rule                                                                                                                                                           |
| --------------------- | -------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                | no       | `3001`    | digits only, 1..65535                                                                                                                                          |
| `HOST`                | no       | `0.0.0.0` | non-empty                                                                                                                                                      |
| `DATABASE_URL`        | yes      | -         | non-empty string (the `orders` PostgreSQL database)                                                                                                            |
| `REDIS_URL`           | yes      | -         | URL with scheme `redis` or `rediss` (the product cache it invalidates)                                                                                         |
| `PRIVATE_API_KEY`     | yes      | -         | at least 32 characters, printable ASCII without space (`0x21`..`0x7E`); clients send it in `x-api-key`                                                         |
| `LOG_LEVEL`           | no       | `info`    | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`; empty means unset                                                                                |
| `SHUTDOWN_TIMEOUT_MS` | no       | `10000`   | digits only, 1..600000                                                                                                                                         |
| `TRUST_PROXY`         | no       | empty     | comma-separated proxy addresses, CIDR networks or `loopback`, `linklocal`, `uniquelocal`; empty trusts none (see Rate limits)                                  |
| `RATE_LIMIT_MAX`      | no       | `300`     | digits only, 1..1000000; requests per minute per client IP                                                                                                     |
| `SLOW_QUERY_MS`       | no       | `200`     | digits only, 0..60000; a statement that runs longer is logged at warn as `slow query` (SQL text and `durationMs`, never the parameters)                        |
| `SLOW_REDIS_MS`       | no       | `50`      | digits only, 0..60000; a Redis command that takes longer is logged at warn as `slow redis command` (command name and `durationMs`, never the key or arguments) |

## Rate limits

`RATE_LIMIT_MAX` (300) requests per minute per client IP, one bucket for every route, counted in Redis
(`orders:rate-limit:global:<ip>`, fixed one-minute window) and shared by every replica. `GET /health` and `/ready` are
never limited; `/openapi.json` is behind the key and counted like every other route. Responses carry
`X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`; over the limit the answer is `429 RATE_LIMITED`
(problem+json) with `Retry-After`. The count runs before the key check, so guessing keys is limited too. `TRUST_PROXY`
and the fail-open behavior while Redis is down are as in public-api (see its README, Rate limits): with Redis down
there is no limit on key guessing.

## Run locally

From the repository root, with Postgres and Redis from `compose.yaml` running (`pnpm db:up`) and migrations applied
(`pnpm db:deploy`; see the [root README](../../README.md)):

```sh
cp apps/private-api/.env.example apps/private-api/.env   # local values that match compose.yaml
pnpm --filter @orders/private-api dev                     # node --env-file-if-exists=.env --watch src/server.ts
pnpm --filter @orders/private-api start                   # the same without --watch
```

Tests run against the test database `orders_test` and Redis DB 15 and need `TEST_DATABASE_URL` and `TEST_REDIS_URL` in
`packages/core/.env` (copy it from `packages/core/.env.example`):

```sh
pnpm --filter @orders/private-api test
pnpm --filter @orders/private-api tsc
```

Docker: the image is built from `apps/private-api/Dockerfile` with the repository root as the build context. With
compose, `PRIVATE_API_KEY` must come from the shell or the root `.env` (copied from `.env.docker.example`); the other
values come from `apps/private-api/.env.example`, with `DATABASE_URL` and `REDIS_URL` replaced by the compose network
addresses.

```sh
cp .env.docker.example .env                          # once; fake values, replace them
docker compose --profile apps up -d --build          # migrate, then public-api, private-api and worker
docker compose --profile apps stop                   # graceful stop
```

The API is published on `127.0.0.1:${PRIVATE_API_PORT:-3001}`.

## Operations

- **Deploy order.** Migrations first (the `docker/migrate/Dockerfile` image runs `prisma migrate deploy`; compose starts
  the app only after `migrate` exits 0). This app writes `product.created`, `product.price_changed` and
  `order.status_changed`, so when a release adds an event type the order is: migration, then worker, then private-api.
  The request id migrations (`20261215120000_outbox_request_id`, `20261215120100_outbox_request_id_check`,
  `20261215120200_outbox_request_id_check_validate`) must be applied before this release is deployed: the app stores
  the request id with every outbox event, so without the column every write that emits an event fails (P2022).
- **`/health`** is static liveness: `200 {"status":"ok"}` whatever the state of Postgres and Redis.
- **`/ready`** needs no key. It pings Postgres (`SELECT 1`) and Redis (`PING`) concurrently, each with its own timeout;
  concurrent probes share one check. It answers `200 {"status":"ready","checks":{"database":"up","cache":"up"|"down"}}`
  while Postgres is up and `503` with `"status":"not_ready"` and `"database":"down"` when it is not. Meanwhile every
  database-backed route answers `503 SERVICE_UNAVAILABLE` with `Retry-After: 1`. With the cache down, rate limits also
  fail open.
- **Graceful shutdown.** On `SIGTERM` or `SIGINT` the app stops accepting requests and lets in-flight ones finish
  (including their cache invalidation), then disconnects Redis and Postgres. It exits 0 if every step succeeded,
  otherwise 1. If this takes longer than `SHUTDOWN_TIMEOUT_MS` (10 s by default), or a second signal arrives, it exits 1
  at once. The container grace period must be longer than `SHUTDOWN_TIMEOUT_MS`: compose sets `stop_grace_period: 15s`.

## Further reading

- [How it works](docs/how-it-works.md): startup, the API-key guard and every endpoint step by step.
- [System walkthrough](../../packages/core/docs/system-walkthrough.md) and the [root README](../../README.md).
