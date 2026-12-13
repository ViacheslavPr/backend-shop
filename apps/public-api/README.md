# @orders/public-api

The HTTP API for shop users (web and mobile). It owns users and their refresh tokens (register, log in, refresh,
log out) and the logged-in user's orders (create, list, read, status history). It reads products through the Redis
cache but never writes them, and it only appends `order.created` to the outbox; `apps/worker` delivers it. It holds no
business rules: each route parses the request, calls a service from `@orders/core` and maps the result to a contract
DTO.

## Endpoints

Port `3000` by default. Errors are `application/problem+json`. Each `GET` also answers `HEAD`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | none | create a user and start a session (access and refresh token) |
| `POST` | `/auth/login` | none | log in with email and password, get an access and a refresh token |
| `POST` | `/auth/refresh` | refresh token in the body | rotate the refresh token, get a new access token |
| `POST` | `/auth/logout` | refresh token in the body | end the session: revoke every still-active refresh token of that token's family; `204` even for an unknown token |
| `GET` | `/products` | none | list products (read-through Redis cache) |
| `GET` | `/products/:id` | none | read one product (read-through Redis cache) |
| `POST` | `/orders` | `Authorization: Bearer <JWT>` | create an order; needs an `Idempotency-Key` header |
| `GET` | `/orders` | `Authorization: Bearer <JWT>` | the caller's orders, cursor-paginated |
| `GET` | `/orders/:id` | `Authorization: Bearer <JWT>` | one of the caller's orders |
| `GET` | `/orders/:id/history` | `Authorization: Bearer <JWT>` | status history of one of the caller's orders |
| `GET` | `/health` | none | liveness: always `200 {"status":"ok"}`, touches neither Postgres nor Redis |
| `GET` | `/ready` | none | readiness: pings Postgres and Redis (see Operations) |
| `GET` | `/docs` | none | Swagger UI over this API's OpenAPI 3.1 document (see API documentation) |
| `GET` | `/openapi.json` | none | the OpenAPI 3.1 document of this API as JSON |

The token check on `/orders*` runs before the body is parsed, so a request without a valid token gets `401` before any
`415`, `400` or `413`. Request and response shapes are the Zod schemas in `@orders/contracts`
(`packages/contracts/src`).

## API documentation

Every route except `/health` and the docs routes themselves (`UNDOCUMENTED_ROUTES`) is described in an OpenAPI 3.1 document built from the same Zod schemas the handlers parse with
(`src/routes/operations`). It is served openly: Swagger UI on `GET /docs`, the JSON on `GET /openapi.json`. A copy is
committed as `apps/public-api/openapi.json`, so API changes show in PR diffs. After changing a route, a schema, its
`.meta` or this app's version, run `pnpm openapi:update` from the repository root and commit the file; the operations
test fails while the committed file differs from the generated and served document.

## Configuration

Read from the environment by `src/config/index.ts` (shared rules: `baseEnvShape` in
`packages/core/src/platform/process/env/env-schemas`). Every invalid variable is reported in one error on stderr, which
names the variable but never echoes its value, and the process exits 1 before anything is built.

| Variable | Required | Default | Rule |
|---|---|---|---|
| `PORT` | no | `3000` | digits only, 1..65535 |
| `HOST` | no | `0.0.0.0` | non-empty |
| `DATABASE_URL` | yes | - | non-empty string (the `orders` PostgreSQL database) |
| `REDIS_URL` | yes | - | URL with scheme `redis` or `rediss` (the product cache) |
| `JWT_SECRET` | yes | - | at least 32 bytes (UTF-8), counted after trimming; used as given to sign access tokens (HS256) |
| `LOG_LEVEL` | no | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`; empty means unset |
| `SHUTDOWN_TIMEOUT_MS` | no | `10000` | digits only, 1..600000 |

## Run locally

From the repository root, with Postgres and Redis from `compose.yaml` running (`pnpm db:up`) and migrations applied
(`pnpm db:deploy`; see the [root README](../../README.md)):

```sh
cp apps/public-api/.env.example apps/public-api/.env   # local values that match compose.yaml
pnpm --filter @orders/public-api dev                    # node --env-file-if-exists=.env --watch src/server.ts
pnpm --filter @orders/public-api start                  # the same without --watch
```

Tests run against the test database `orders_test` and Redis DB 15 and need `packages/core/.env`:

```sh
pnpm --filter @orders/public-api test
pnpm --filter @orders/public-api tsc
```

Docker: the image is built from `apps/public-api/Dockerfile` with the repository root as the build context. With
compose, `JWT_SECRET` must come from the shell or the root `.env` (copied from `.env.docker.example`); the other values
come from `apps/public-api/.env.example`, with `DATABASE_URL` and `REDIS_URL` replaced by the compose network
addresses.

```sh
cp .env.docker.example .env                          # once; fake values, replace them
docker compose --profile apps up -d --build          # migrate, then public-api, private-api and worker
docker compose --profile apps stop                   # graceful stop
```

The API is published on `127.0.0.1:${PUBLIC_API_PORT:-3000}`.

## Operations

- **Deploy order.** Migrations first (the `docker/migrate/Dockerfile` image runs `prisma migrate deploy`; compose starts
  the app only after `migrate` exits 0). When a release adds an event type, deploy the worker before the APIs, so the
  worker can handle the event before anyone writes it: migration, then worker, then APIs.
- **`/health`** is static liveness: `200 {"status":"ok"}` whatever the state of Postgres and Redis.
- **`/ready`** pings Postgres (`SELECT 1`) and Redis (`PING`) concurrently, each with its own timeout; concurrent probes
  share one check. It answers `200 {"status":"ready","checks":{"database":"up","cache":"up"|"down"}}` while Postgres is
  up (the catalogue falls back to Postgres when the cache is down) and `503` with `"status":"not_ready"` and
  `"database":"down"` when it is not. Meanwhile every request that reaches the database answers `503 SERVICE_UNAVAILABLE`
  with `Retry-After: 1`; a product read served from the cache still answers `200`. Redis being down at startup is not an error.
- **Graceful shutdown.** On `SIGTERM` or `SIGINT` the app stops accepting requests and lets in-flight ones finish, then
  disconnects Redis and Postgres. It exits 0 if every step succeeded, otherwise 1. If this takes longer than
  `SHUTDOWN_TIMEOUT_MS` (10 s by default), or a second signal arrives, it exits 1 at once. The container grace period
  must be longer than `SHUTDOWN_TIMEOUT_MS`: compose sets `stop_grace_period: 15s`.

## Further reading

- [How it works](docs/how-it-works.md): startup, the request pipeline and every endpoint step by step.
- [System walkthrough](../../packages/core/docs/system-walkthrough.md) and the [root README](../../README.md).
