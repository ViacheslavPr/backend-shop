# @orders/worker

The background process that reads the transactional outbox. Core services write an event row to `outbox_events` in
the same transaction as the business change; the worker polls those rows, acts on them and marks them processed. It
owns event delivery, the retry pauses of failing events and the cleanup of old processed events. It has no HTTP
listener.

## What it processes

| Event type              | Written by                                | What the worker does                                                                                                       |
| ----------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `order.created`         | public-api (`POST /orders`)               | writes a notification log line about the order                                                                             |
| `order.status_changed`  | private-api (`POST /orders/:id/status`)   | writes a notification log line about the status change                                                                     |
| `product.price_changed` | private-api (`PATCH /products/:id/price`) | invalidates the product and the product list in the Redis cache                                                            |
| `product.created`       | private-api (`POST /products`)            | invalidates the product list in the Redis cache (a safety net if private-api could not reach Redis after `POST /products`) |

- **Batches.** Events are claimed in batches with `FOR UPDATE SKIP LOCKED`, so several workers may run at once.
  Delivery is at least once: after a crash an event is processed again.
- **Retries.** A failed attempt increments `attempts`, stores `last_error` and postpones the next attempt
  (`next_attempt_at`): a pause of 2 s, then 4, 8, ... 512 s, capped at 600 s. When `attempts >= MAX_ATTEMPTS` the event
  is dead and is no longer claimed. With the defaults (10 attempts) an event survives about 17 minutes of failures
  (2 + 4 + ... + 512 = 1022 s), so a short Redis outage does not kill it.
- **Cleanup.** The worker deletes processed events older than `OUTBOX_RETENTION_HOURS` itself: once every
  `OUTBOX_CLEANUP_INTERVAL_MS`, in batches of 1000 rows (`FOR UPDATE SKIP LOCKED`). The first run comes one interval
  after start. Unprocessed events (pending and dead) are never deleted.

## Configuration

Read from the environment by `src/config/index.ts` (shared rules: `processEnvShape` in
`packages/core/src/platform/process/env/env-schemas`). Integers are digits only. Every invalid variable is reported in
one error on stderr, which never echoes the values, and the process exits 1 before anything is built.

| Variable                     | Required | Default   | Rule and use                                                                                                                                          |
| ---------------------------- | -------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`               | yes      | -         | non-empty string (the `orders` PostgreSQL database)                                                                                                   |
| `REDIS_URL`                  | yes      | -         | URL with scheme `redis` or `rediss` (the catalog cache it invalidates)                                                                                |
| `POLL_INTERVAL_MS`           | no       | `1000`    | 10..60000; pause between ticks. After consecutive failed ticks it doubles up to 30 s (never below the pause itself) and resets after a successful one |
| `BATCH_SIZE`                 | no       | `50`      | 1..100; events per transaction                                                                                                                        |
| `MAX_ATTEMPTS`               | no       | `10`      | 1..100; attempts before an event is dead                                                                                                              |
| `SHUTDOWN_TIMEOUT_MS`        | no       | `35000`   | 1..600000; how long a graceful stop may take                                                                                                          |
| `SLOW_QUERY_MS`              | no       | `200`     | 0..60000; a statement that runs longer is logged at warn as `slow query` (SQL text and `durationMs`, never the parameters)                            |
| `SLOW_REDIS_MS`              | no       | `50`      | 0..60000; a Redis command that takes longer is logged at warn as `slow redis command` (command name and `durationMs`, never the key or arguments)     |
| `OUTBOX_RETENTION_HOURS`     | no       | `168`     | 1..8760; how many hours processed events are kept                                                                                                     |
| `OUTBOX_CLEANUP_INTERVAL_MS` | no       | `3600000` | 60000..86400000; pause between cleanup runs                                                                                                           |
| `LOG_LEVEL`                  | no       | `info`    | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`; empty means unset                                                                       |

## Run locally

From the repository root, with Postgres and Redis from `compose.yaml` running (`pnpm db:up`) and migrations applied
(`pnpm db:deploy`; see the [root README](../../README.md)):

```sh
cp apps/worker/.env.example apps/worker/.env   # local values that match compose.yaml
pnpm --filter @orders/worker dev                # node --env-file-if-exists=.env --watch src/main.ts
pnpm --filter @orders/worker start              # the same without --watch
```

Tests run against the test database `orders_test` and Redis DB 15 and need `packages/core/.env`:

```sh
pnpm --filter @orders/worker test
pnpm --filter @orders/worker tsc
```

Docker: the image is built from `apps/worker/Dockerfile` with the repository root as the build context. With compose,
the settings come from `apps/worker/.env.example` (including `SHUTDOWN_TIMEOUT_MS=35000`), with `DATABASE_URL` and
`REDIS_URL` replaced by the compose network addresses. The worker needs no secret from the root `.env`, but
`docker compose --profile apps up` starts the APIs too, and they need their secrets from it
(`cp .env.docker.example .env`).

```sh
cp .env.docker.example .env                          # once; fake values, replace them
docker compose --profile apps up -d --build          # migrate, then public-api, private-api and worker
docker compose --profile apps stop                   # graceful stop: the worker gets 40 s
```

## Operations

- **Deploy order.** Migrations first, then the worker, then the APIs. The worker must handle a new event type before an
  API writes it, or the old worker marks the new events as failed (`InvalidEventError`) until they die. For
  `product.created` (F10): migrations `20261212200000_product_created_event` and
  `20261212200500_product_created_event_validate`, then the worker, then private-api. For
  `20261212210000_outbox_retry_and_cleanup`: the migration, then the worker and the APIs; the new code reads
  `next_attempt_at` and Prisma's `create` in the APIs returns it in `RETURNING`, so before the migration the queries
  fail with P2022. Roll back in the reverse order.
- **Request id migration.** `20261215120000_outbox_request_id`, `20261215120100_outbox_request_id_check` and
  `20261215120200_outbox_request_id_check_validate` first, then the worker and the APIs: the worker selects
  `request_id` in its claim, the APIs write it, and both fail against a database without the column.
- **Logs.** Every line is one JSON object. Every line written while an event is processed carries `eventId` and, when
  the event was written inside an HTTP request, that request's `requestId`: `notification: order created`,
  `notification: order status changed`, `outbox event processed` (debug), `outbox event failed`, `outbox event dead`.
  `jq -c 'select(.requestId == "<id>")' public-api.log private-api.log worker.log` follows one request into the worker.
  At `debug`: `outbox batch finished` `{ claimed, processed, failed, durationMs }` per non-empty batch. `outbox cleanup
  finished` has `durationMs`; a graceful stop ends with `shutdown complete` `{ signal, exitCode, durationMs }`. Slower
  than `SLOW_QUERY_MS` / `SLOW_REDIS_MS`: `slow query` / `slow redis command` at warn.
- **Health and readiness.** The worker has no `/health` or `/ready`: it has no HTTP listener. It does not check
  Postgres or Redis at startup; while Postgres is down every tick logs `outbox batch failed` and the process keeps
  running. A running process is a live worker.
- **Graceful shutdown.** On `SIGTERM` or `SIGINT` the loop starts no new batch, the batch in flight commits or rolls
  back, a running cleanup stops between batches after its current DELETE, then Redis and Postgres are disconnected.
  `SHUTDOWN_TIMEOUT_MS` defaults to 35 s, longer than the 30 s batch transaction, so the batch in flight can finish. The
  container grace period (between SIGTERM and SIGKILL) must be at least 35 s: Docker defaults to 10 s
  (`docker stop -t`, `stop_grace_period`; compose sets 40 s) and Kubernetes to 30 s (`terminationGracePeriodSeconds`).
  Otherwise SIGKILL cuts the batch off before the timeout; Postgres rolls it back and the rows are claimed again.

### Dead events

An event is dead when it is unprocessed and has used up its attempts. To find dead events:

```sql
SELECT id, type, attempts, last_error
FROM outbox_events
WHERE processed_at IS NULL AND attempts >= <MAX_ATTEMPTS>;
```

To replay one after fixing the cause:

```sql
UPDATE outbox_events SET attempts = 0, last_error = NULL, next_attempt_at = now() WHERE id = '<id>';
```

`next_attempt_at = now()` removes the pause: without it the event would wait up to 10 minutes after its last failure.

- Raising `MAX_ATTEMPTS` revives dead events: they match `attempts < MAX_ATTEMPTS` again.
- Lowering `MAX_ATTEMPTS` silently buries events with `attempts >= MAX_ATTEMPTS`, without an `outbox event dead` log
  line.
- Dead rows stay in the partial index on `processed_at IS NULL` and are scanned by every claim. The automatic cleanup
  does not touch them; if they pile up, they have to be handled by hand.

## Further reading

- [How it works](docs/how-it-works.md): the loop, one batch step by step, the event types and failure scenarios.
- [System walkthrough](../../packages/core/docs/system-walkthrough.md) and the [root README](../../README.md).
