# Worker: how it works

A step-by-step walkthrough of `apps/worker`, to read together with a colleague. It is about
**processes**: what runs, in which order, and what happens when something breaks.

- The whole system in diagrams: [system walkthrough](../../../packages/core/docs/system-walkthrough.md)
  (section 5 is the one-picture version of this document).
- Env variables, how to run, finding and replaying dead events: [worker README](../README.md).

Paths below are relative to `apps/worker/src` unless they start with `packages/`. Every statement was checked
against the code after fixes F1–F23 (`packages/core/docs/2026-12-12-fixes-plan.md`).

---

## 1. What the worker is

The worker is the reading half of a **transactional outbox**. Core services write an event row in
the same transaction as the business change. The worker polls those rows and acts on them.

```
 apps/public-api, apps/private-api                  apps/worker
 (call core services)                                (polls, no HTTP)
        │                                                  ▲
        ▼                                                  │ SELECT ... FOR UPDATE
 ┌─────────────── one DB transaction ──────────────┐       │ SKIP LOCKED
 │ INSERT/UPDATE products, INSERT orders, ...      │       │
 │ INSERT outbox_events (type, version 1, payload) │       │
 └────────────────────────┬────────────────────────┘       │
                          │ commit                         │
                          ▼                                │
                ┌──────────────────────┐                   │
                │ outbox_events table  ├───────────────────┘
                └──────────────────────┘
                                         worker then:
                                           product.created       → Redis invalidation (list)
                                           product.price_changed → Redis invalidation
                                           order.created         → notification log line
                                           order.status_changed  → notification log line
```

- **Writers.** Every event goes through `outboxRepository.append(tx, type, payload)` in
  `packages/core/src/modules/outbox/repositories/outbox`. It validates the payload with the
  contract schema _before_ the INSERT (a bad payload throws a `ZodError` and the caller's
  transaction fails) and always writes `version = EVENT_VERSION` (1, from `@orders/contracts`).
- **The row.** `outbox_events` (`packages/core/prisma/schema.prisma`, migrations `..._core`,
  `..._db_clock_keyset`, `..._outbox_retry_and_cleanup` and `..._outbox_request_id`): `id` uuid, `type`, `version`,
  `payload` jsonb, `occurred_at`, `processed_at`, `attempts` (default 0), `last_error`,
  `next_attempt_at`, `request_id`.
  - `request_id` is the `x-request-id` of the HTTP request whose transaction wrote the event: the outbox repository
    reads it from the ambient log context (`currentRequestId()`). NULL outside a request (seed, scripts) and for rows
    older than the column. `outbox_events_request_id_check` keeps out `''`, which `EventEnvelope.requestId` (a
    non-empty string) could never carry.
  - `occurred_at` defaults to `clock_timestamp()`: the time of the INSERT, not of the transaction start.
  - `next_attempt_at` also defaults to `clock_timestamp()`, so a new event is due at once. Each
    failure moves it into the future (section 4); the claim skips the row until then.
  - CHECKs: `type` is one of the four known types (`EVENT_TYPES` in `@orders/contracts`; the fourth,
    `product.created`, came with migration `..._product_created_event`, added `NOT VALID` and validated by
    `..._product_created_event_validate`), `version >= 1`, `attempts >= 0`.
  - Partial index `outbox_events_unprocessed_idx` on `(occurred_at, id) WHERE processed_at IS NULL`:
    the claim query's order. `next_attempt_at` is not in it: pending rows are few, and the claim
    reads and locks their heap rows anyway. Paused and dead rows stay in this index too, so a long
    outage with thousands of paused rows makes each claim scan past them. Acceptable: a paused row is
    claimed again once its pause ends, so it leaves the index when it is processed or goes dead; a dead
    row stays in the index until it is replayed or deleted by hand, since the cleanup never deletes it.
  - Partial index `outbox_events_processed_at_idx` on `(processed_at) WHERE processed_at IS NOT
    NULL`: what the cleanup searches.
- **The worker deletes old processed rows.** Every `OUTBOX_CLEANUP_INTERVAL_MS` (default 1 hour)
  it deletes rows processed more than `OUTBOX_RETENTION_HOURS` ago (default 168, one week).
  Unprocessed rows, pending or dead, are never deleted (section 2, "The cleanup").

---

## 2. Startup and shutdown

### Configuration (`config/index.ts`)

| Variable                                 | Range           | Default | Used for                                                                                               |
| ---------------------------------------- | --------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `POLL_INTERVAL_MS`                       | 10..60000       | 1000    | pause between the end of one tick and the start of the next (longer after failed ticks, see section 3) |
| `BATCH_SIZE`                             | 1..100          | 50      | rows claimed per transaction                                                                           |
| `MAX_ATTEMPTS`                           | 1..100          | 10      | failures before an event is dead                                                                       |
| `SHUTDOWN_TIMEOUT_MS`                    | 1..600000       | 35000   | how long a graceful stop may take                                                                      |
| `OUTBOX_RETENTION_HOURS`                 | 1..8760         | 168     | how long a processed event is kept                                                                     |
| `OUTBOX_CLEANUP_INTERVAL_MS`             | 60000..86400000 | 3600000 | pause between cleanup runs; the first run comes one interval after start                               |
| `SLOW_QUERY_MS`                          | 0..60000        | 200     | a statement that runs longer is logged at warn as `slow query`                                         |
| `SLOW_REDIS_MS`                          | 0..60000        | 50      | a Redis command that takes longer is logged at warn as `slow redis command`                            |
| `DATABASE_URL`, `REDIS_URL`, `LOG_LEVEL` |                 |         | see the README                                                                                         |

- Integers must be digits only (`boundedIntegerSchema` in core): `1e3` or ` 50` are rejected.
- `BATCH_SIZE` is capped at 100 because of the transaction timeout (see section 4).
- An invalid config prints the error (never the values) and exits 1 before anything is built
  (`loadConfigOrExit`).

### What `main.ts` builds

```
 loadConfigOrExit(() => loadConfig(process.env))   bad env → print, exit 1
   │
   ├─ createLogger({ service: 'worker', level: LOG_LEVEL })
   ├─ createWorkerPrismaClient(DATABASE_URL,         connects on first query;
   │    { slowQueries: { log, thresholdMs:           3 s connect timeout, 25 s
   │      SLOW_QUERY_MS } })
   │                                                 statement_timeout, 30 s
   │                                                 transaction timeout
   ├─ observeSlowRedisCommands({ log,                warn per slow Redis command
   │    thresholdMs: SLOW_REDIS_MS })
   ├─ createRedisClient(REDIS_URL, logger)           fail-fast: no offline queue,
   │                                                 no retries, 200 ms command
   │                                                 timeout, 1 s connect timeout,
   │                                                 reconnect every 200 ms..2 s
   ├─ createWorkerLoop({prisma, redis, logger}, {pollIntervalMs, batchSize, maxAttempts,
   │                    outboxRetentionHours, outboxCleanupIntervalMs})
   ├─ handleShutdownSignals(SIGTERM, SIGINT → shutdown handler)
   ├─ loop.start()                                   first tick after 0 ms,
   │                                                 first cleanup after one interval
   └─ log "worker started" with the five settings
```

The worker does not check the DB or Redis at startup. If Postgres is down, every tick logs
`outbox batch failed` and the process keeps running (covered by `main.test.ts`).
The 3 s connect timeout also bounds the wait for a free pool slot: when all 10 connections are busy, a query fails
after 3 s instead of queueing, so the batch fails and the loop backs off like on any other database error.

### Deploy order

Four groups of migrations have a deploy order; the last three change what the worker reads or
writes. Each must be applied (`prisma migrate deploy`) before the code that depends on it:

| Migration                                                                                                                       | Fix                                               | Order                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261212190000_order_item_quantity_max`, `20261213120000_order_item_quantity_max_not_valid`                                    | F1, `order_items.quantity <= MAX_ORDER_QUANTITY`  | does not touch the worker. The CHECK is `NOT VALID`: new lines are checked, older lines above 10000 are kept, so it never fails on existing data; the second file converts a database that had applied the earlier, validating version of the first file |
| `20261212200000_product_created_event`, `20261212200500_product_created_event_validate`                                         | F10, `product.created`                            | migration → worker → private-api (section 5)                                                                                                                                                                                                             |
| `20261212210000_outbox_retry_and_cleanup`                                                                                       | F11, F13, `next_attempt_at` and the cleanup index | migration → worker and both APIs: the new claim and `markFailed` use `next_attempt_at`, and Prisma's `create` of an outbox row in the APIs returns it; without the column both fail with P2022                                                           |
| `20261215120000_outbox_request_id`, `20261215120100_outbox_request_id_check`, `20261215120200_outbox_request_id_check_validate` | request id, `outbox_events.request_id`            | migration → worker and both APIs: the claim selects `request_id`, and the APIs write it with every event; without the column both fail with P2022                                                                                                        |

### How stop works

The shutdown handler is the shared one from core (`platform/process/lifecycle/shutdown`). For the
worker, "close the app" means `loop.stop()`.

```
 SIGTERM / SIGINT
   │ log "shutting down"
   │ start timer SHUTDOWN_TIMEOUT_MS (unref'd) ──────────────────┐
   ▼                                                             │
 loop.stop()                                                     │
   1. abort the AbortController → drain starts no new batch,     │
                                  schedulePass schedules nothing │
   2. clearTimeout(next tick)   → an unfired tick never runs     │
   3. cleanup: abort, clearTimeout(next run)                     │
   4. await the in-flight tick  → batch commits or rolls back    │
      and the running cleanup   → its current DELETE finishes,   │
                                  no further batch starts        │
   ▼                                                             │
 disconnectCache: redis.disconnect()   (sync, a throw is logged) │
 disconnectDatabase: prisma.$disconnect()  (runs even so)        │
   ▼                                                             ▼
 exit 0, or exit 1 if a step threw        timer fires first → log "forcing exit before
                                          shutdown completed" {reason: "shutdown timeout"}
                                          → exit 1
 second signal while stopping → same forced exit 1,
   reason "second <signal>" (e.g. "second SIGTERM")
```

- Each step runs on its own: a step that throws is logged with `{ err }` as `failed to close
  server` / `failed to disconnect cache` / `failed to disconnect database` and makes the exit
  code 1 (exactly one exit). The cache and the database are disconnected even if an earlier step
  failed, including a synchronous throw from `redis.disconnect()`.
- A forced exit drops the DB connection, so Postgres rolls the open batch back. Its rows stay
  unprocessed with `attempts` unchanged and are claimed again by the next run. `main.test.ts`
  checks the forced exit while the claim is still blocked: exit 1, row unprocessed, attempts 0.
- The worker passes its own default to `processEnvShape`: 35 s, longer than the 30 s batch
  transaction timeout, so a slow batch in flight at shutdown finishes instead of being cut off
  (the HTTP services keep 10 s). The container grace period must be at least 35 s too (Docker
  defaults to 10 s, Kubernetes to 30 s), or SIGKILL cuts the batch off first; see the README.

### The cleanup (`outbox/processing/{cleanup-schedule,cleanup}`, `outbox/store/delete-processed`, `shared/timer-chain`)

The loop owns a second `setTimeout` chain for the cleanup, built like the loop's own on `shared/timer-chain`
(`createTimerChain`): start once, then on stop abort the signal, cancel the pending run and await the running one. The
cleanup adds only the run itself. It starts with the loop, and its first run comes one `OUTBOX_CLEANUP_INTERVAL_MS`
after `start()`, not at startup: a restart loop does not turn into a delete loop. The next run is scheduled when the
previous one ends, so runs never overlap.

One run deletes in batches of `CLEANUP_BATCH_SIZE = 1000` until a batch comes back short:

```sql
DELETE FROM outbox_events WHERE id IN (
  SELECT id FROM outbox_events
  WHERE processed_at < now() - make_interval(hours => $retentionHours)
  LIMIT 1000
  FOR UPDATE SKIP LOCKED)
```

- Each DELETE is its own short statement: no long transaction, at most 1000 row locks.
- `processed_at < ...` never matches an unprocessed row, so pending and dead events stay (tested).
- `SKIP LOCKED`: a row another transaction holds is skipped, not waited for (tested); a second
  worker running its own cleanup takes different rows.
- `loop.stop()` aborts the run: the signal is checked between batches, the current DELETE
  finishes, and `stop()` waits for it (tested with a held table lock).
- A run logs `info` `outbox cleanup finished` with `deleted` and `durationMs`. A failed run (Postgres down, say)
  logs `error` `outbox cleanup failed` and the next run is still scheduled.

---

## 3. The loop (`outbox/processing/worker-loop`, `shared/timer-chain`, `outbox/processing/drain`)

**A `setTimeout` chain, not `setInterval`.** The next tick is scheduled only after the current
one has finished, so two ticks of one process never overlap, however long a batch takes. With
`setInterval` a slow batch would have a second one started next to it. Calling `start()` twice
does not open a second chain. The chain itself (start once; stop aborts, cancels and awaits) is `createTimerChain` in
`shared/timer-chain`, shared with the cleanup; the loop adds only the failure backoff.

**One tick = one `drain`.** `drain` runs `processBatch` and repeats it while all of these hold:

- the batch was full (`claimed === batchSize`), so there may be more;
- the batch had no failed events (`failed === 0`);
- no stop has been requested (checked _between_ batches, never inside one).

A batch with a failed event ends the tick. That is deliberate: a bad event at the head of the
queue must not spin the loop in a hot retry; it waits one poll interval.

**A failed tick.** If `drain` throws (in practice a DB error rolled back the batch), the loop logs
`outbox batch failed` at error level with a one-line `error` description, and backs off: after
`n` failed ticks in a row the next tick waits `max(poll, min(poll × 2^n, 30 s))`
(`MAX_FAILURE_BACKOFF_MS`). The wait doubles until it reaches the 30 s cap and then stays there,
so it never overflows; with `POLL_INTERVAL_MS` above the cap (up to 60000) the wait is simply the
poll interval, never shorter. One successful tick resets it to `POLL_INTERVAL_MS`. With the
default poll of 1 s a Postgres outage is retried after 2, 4, 8, 16 s, then every 30 s. `stop()`
during a backoff wait cancels the pending tick. A batch with a failed _event_ is not a failed
tick: it does not back off.

```
 time ─────────────────────────────────────────────────────────────────────────►

 start()
   │0 ms
   ▼
 [tick: batch(50 full) batch(50 full) batch(12)]──wait poll──[tick: batch(0)]──wait──►
                                                ▲
                                                └ ends: batch not full

 [tick: batch(50, 1 failed)]──wait poll──[tick: ...]     ends: a failure in the batch
 [tick: DB error → log "outbox batch failed"]──wait 2×poll──[tick: DB error]──wait 4×poll──► … ≤ 30 s
 [tick: DB error]──wait 4×poll──[tick: ok]──wait poll──[tick: ...]        success resets the wait

 stop() during a tick:  ...batch(50 full) │abort│ → current batch finishes → no new tick
```

---

## 4. One batch, step by step (`outbox/processing/process-batch`)

```
 processBatch
 ┌──────────────── prisma.$transaction, timeout 30 s ──────────────────────────┐
 │ claimBatch: SELECT ... FOR UPDATE SKIP LOCKED   → rows (oldest first)       │
 │                                                                             │
 │ for each row, one at a time, inside                                         │
 │ runWithLogContext({ requestId, eventId }) of the row:                       │
 │   decodeEvent(row) ── InvalidEventError ──┐                                 │
 │   handleEvent(...)  ── any error ─────────┤                                 │
 │        │ ok                               ▼                                 │
 │        ▼                                  markFailed: attempts + 1,         │
 │   markProcessed:                          last_error, next_attempt_at,      │
 │                                           RETURNING attempts                │
 │   processed_at = clock_timestamp()        │                                 │
 │   queue DEBUG "outbox event processed"    ├─ attempts < max → queue WARN    │
 │                                           │    "outbox event failed"        │
 │                                           └─ attempts = max → queue ERROR   │
 │                                                "outbox event dead"          │
 │   a DB error in claim/mark ─────────────────► throw → whole batch ROLLBACK  │
 └──────────────────────────────────────── COMMIT ─────────────────────────────┘
   │
   ▼  emit queued log lines (only reached after a commit), each in its row's context
   logBatchFinished: DEBUG "outbox batch finished" (only when rows were claimed)
   return { claimed, failed }
```

### The transaction and its 30 s timeout

`BATCH_TRANSACTION_TIMEOUT_MS = 30_000`. Prisma's default of 5 s is too short: in the worst case
every event in a batch of 100 waits the full 200 ms Redis command timeout, which is 20 s. The
`BATCH_SIZE` cap of 100 exists to keep that worst case under 30 s. (The 20 s estimate counts
Redis only, not the DB round trips per row.)

The row locks from the claim are held for the whole transaction, including while handlers talk
to Redis.

The worker's client (`createWorkerPrismaClient`, `outbox/processing/database-client`) gives every
interactive transaction `BATCH_TRANSACTION_TIMEOUT_MS` (30 s; `processBatch` sets none of its own)
and every connection `statement_timeout` = `WORKER_STATEMENT_TIMEOUT_MS` (25 s), strictly below it:
a stuck statement is canceled by the server, failing the batch for a retry and freeing the
connection, before Prisma expires the transaction (Prisma does not abort a query in flight, so a
statement timeout above the transaction one would let a late lock through on an expired
transaction and fail with P2028 instead). Every worker statement is short: the claim (one
`SELECT … FOR UPDATE SKIP LOCKED` of at most `MAX_BATCH_SIZE` rows), the per-event `UPDATE`s, and
the cleanup `DELETE` of at most `CLEANUP_BATCH_SIZE` (1000) rows, which runs outside the batch
transaction; only a lock wait could take long. The APIs' `DATABASE_STATEMENT_TIMEOUT_MS` (4 s) would
be too short here. The worker tests build their clients with the same factory, and the ratio is
tested at a scaled-down pair with the outbox table lock held past both.

### The claim query (`outbox/store/claim-batch`)

```sql
SELECT id, type, version, payload, occurred_at, attempts, request_id FROM outbox_events
WHERE processed_at IS NULL AND attempts < $maxAttempts AND next_attempt_at <= clock_timestamp()
ORDER BY occurred_at, id
LIMIT $batchSize
FOR UPDATE SKIP LOCKED
```

- **Filters:** not processed yet, not dead, and its retry pause is over. "Dead" is not a column:
  it is `attempts >= MAX_ATTEMPTS` with the _current_ setting. Raising `MAX_ATTEMPTS` brings dead
  events back; lowering it silently retires events without a "dead" log line.
- **Order:** oldest first, `id` as the tie-break, whatever `next_attempt_at` is. Matches the
  partial index.
- **`FOR UPDATE SKIP LOCKED`:** rows locked by another transaction are skipped, not waited for.
  This is what lets several workers run side by side.

### Each event

1. **Decode** (`events/decode-event`): the row is checked against `EventEnvelope` from
   `@orders/contracts` (uuid id, known type, integer version >= 1, ISO `occurredAt`, payload for
   that type, and the optional `requestId`: the row's `request_id`, left out when NULL). Then the
   version must be exactly `EVENT_VERSION` (1), the same constant from
   `@orders/contracts` that the writer uses. Either failure throws `InvalidEventError`; the message
   has zod paths and messages only, never payload values.
2. **Handle** (`events/handle-event`): dispatch by `type` to one handler (section 5).
3. **Mark** (`outbox/store/mark-event`):
   - success: `processed_at = clock_timestamp()` (only if still null);
   - decode or handler error: `attempts = attempts + 1`, `last_error` = `describeFailure(error)`:
     one line `"<name>: <message>"`, line breaks replaced by spaces, cut to at most 500
     characters (a split surrogate pair is dropped), no stack.
     The new `attempts` decides the log line: below max is a warning (`outbox event failed`),
     at max is an error (`outbox event dead`).
   - the same error also pauses the event: `next_attempt_at = clock_timestamp() + least(2 * 2^(n-1), 600)` seconds,
     where `n` is the new `attempts`. So 2, 4, 8, ... 512 s, then 600 s from the tenth failure on. Both caps apply
     before the interval is built: the exponent is cut to 9 (`least(attempts, 9)`, the first one past 600 s) because
     `2^attempts` overflows float8 past about 1023 attempts, and `least(..., 600)` caps the seconds; a row edited by
     hand to 2000 attempts still pauses 600 s (tested). With the default `MAX_ATTEMPTS = 10` an event fails nine times
     with pauses of 2 + 4 + ... + 512 = 1022 s (about 17 minutes) before the tenth failure makes it dead. Constants:
     `RETRY_BASE_DELAY_SECONDS`, `MAX_RETRY_DELAY_SECONDS`.

A failed event does not stop the batch: the following rows are still processed.

### What rolls the whole batch back

| Rolls back the batch                                                   | Does not                              |
| ---------------------------------------------------------------------- | ------------------------------------- |
| any error from the claim, `markProcessed` or `markFailed` (a DB error) | a decode error                        |
| exceeding the 30 s transaction timeout                                 | a handler error (Redis down included) |
| the process dying before COMMIT                                        |                                       |

Only decode and handler errors are caught (`processEvent`). Anything else escapes, Prisma rolls
back, and `drain` rethrows to the loop (section 3). After a rollback, no row shows any trace of
the batch: `attempts` and `processed_at` are as before.

Rollback undoes only DB writes. Redis invalidations and notification log lines that already
happened in that batch stay done, and happen again on the retry.

### Logs after commit, and why

The bookkeeping lines (`outbox event processed` / `failed` / `dead`) are queued in a list and
written only after the transaction commits. If the batch rolled back, those lines would describe
state that never existed, and the retry would log them again: for example a "dead" line for an
event that is not dead. Tests check this: a rolled-back batch logs no failed or dead line, and the
committed retry logs exactly one.

Notification log lines from handlers are **not** queued: they are written when the handler runs
and can repeat after a rollback (see `PendingLogs` in `types.ts`).

### Request id and event id on every line of an event

Each claimed row is processed inside `runWithLogContext({ requestId, eventId })` (`eventLogContext` in `process-batch`):
`requestId` is the row's `request_id` (left out when NULL), `eventId` its `id`. The logger's mixin adds both to every
line written meanwhile: the handler's `notification: order created`, a slow Redis command, a slow query. The queued
bookkeeping lines keep the context they were queued in and are written inside it after the commit, so `outbox event
processed`, `outbox event failed` and `outbox event dead` carry the same two fields. The decoded `EventEnvelope` carries
`requestId` too. One `jq 'select(.requestId == "<id>")'` over the API and worker logs shows a request and everything its
events caused.

After a batch that claimed events the worker logs `debug` `outbox batch finished` `{ claimed, processed, failed,
durationMs }`, outside any event's context. An empty poll logs nothing, so `LOG_LEVEL=debug` stays readable on an idle
worker.

---

## 5. The event types

Payload schemas: `packages/contracts/src/events/index.ts`. Every event is written with version `EVENT_VERSION` (1).
Each handler reads nothing from the DB and writes only to Redis or the log
(comment in `events/handle-event`).

### `product.price_changed`

- **Emitted by** `updateProductPrice` (`packages/core/src/modules/catalog/services/catalog`), in
  its transaction: lock the product row, read it, `UPDATE` the price, append the event. If the new
  price equals the old one, nothing is written and no event is emitted.
- **Payload:** `{ productId: int, oldPriceMinor: Int4, newPriceMinor: Int4 }`.
- **Handler:** `invalidateProductOrThrow(redis, productId)`
  (`packages/core/src/modules/catalog/cache/catalog`). In one `MULTI ... EXEC`: set
  `orders:v1:products:generation` to a new random UUID, and `DEL` `orders:v1:products:<id>` and
  `orders:v1:products:list`.
  A Redis error is thrown, so the event counts as failed. No log line on success.
  The fail-soft `invalidateProduct` (logs, never throws) is the API's variant; the worker
  deliberately uses the throwing one so a failure is retried.
- **Safe twice:** deleting keys that are already gone succeeds, and a second new generation token
  only makes in-flight cache writes refuse once more. Worst case: one extra cache miss.

### `product.created`

- **Emitted by** `createProduct` (`packages/core/src/modules/catalog/services/catalog`), in one
  transaction with the product INSERT: if the event cannot be written, the product is rolled back.
  Called by private-api `POST /products`. The seed writes products directly and emits nothing.
- **Payload:** `{ productId: int }`.
- **Handler:** `invalidateProductListOrThrow(redis)`
  (`packages/core/src/modules/catalog/cache/catalog`). In one `MULTI ... EXEC`: set
  `orders:v1:products:generation` to a new random UUID and `DEL` `orders:v1:products:list`.
  Product keys stay: a missing product is never cached, so the new id has no key to drop.
  A Redis error is thrown, so the event counts as failed and is retried. No log line on success.
  private-api has already tried the fail-soft `invalidateProductList` right after the commit; the
  event is the safety net for when Redis was down at that moment.
- **Safe twice:** same as `product.price_changed`.
- **Deploy order:** migration (the CHECK must accept the type) → worker (must know the type, or
  it fails the event as `InvalidEventError`) → private-api (starts writing it). Rolling the worker
  back requires rolling private-api back first; otherwise an old worker marks `product.created`
  rows as failed until they are dead.

### `order.created`

- **Emitted by** `createOrder` → `insertOrder` (`packages/core/src/modules/orders/services/order`),
  in the order transaction: order, items at current prices, status history `null → CREATED`,
  then the event. An idempotent replay of the same request emits nothing.
- **Payload:** `{ orderId: int, userId: int, totalMinor: int, items: OrderItemDto[] }`.
- **Handler:** one info line `notification: order created` with
  `{ notification, eventId, orderId, userId, totalMinor, itemCount }`, plus `requestId` when the
  event came from a request (section 4, request id and event id). `itemCount` is the number
  of lines, not units. No email, name or other PII. This log line stands in for a real
  notification.
- **Safe twice:** it only logs, so a repeat is a duplicate log line. `eventId` is in the line, so
  duplicates can be told apart. A real sender would have to deduplicate by `eventId`.

### `order.status_changed`

- **Emitted by** `changeOrderStatus`
  (`packages/core/src/modules/orders/services/order-status`), in its transaction: status update
  guarded by the status that was read, status history row, then the event.
- **Payload:** `{ orderId: int, userId: int, fromStatus: OrderStatus, toStatus: OrderStatus }`.
- **Handler:** one info line `notification: order status changed` with
  `{ notification, eventId, orderId, userId, fromStatus, toStatus }`, plus `requestId` when the
  event came from a request.
- **Safe twice:** same as `order.created`.

---

## 6. Failure scenarios

| Situation                           | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | How you would notice                                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bad payload or version != 1         | `InvalidEventError`; `attempts + 1`, `last_error` set, `next_attempt_at` pushed back; the rest of the batch goes on; the tick ends after this batch. Retried after each pause until dead (about 17 minutes with the defaults): a bad payload never fixes itself. The DB CHECK already rejects unknown types, and writers validate the payload with Zod. So in practice this means a payload written by hand, or a version-2 row from a newer writer. An unknown type would need the CHECK changed first.                                                                                      | `warn` `outbox event failed`, later `error` `outbox event dead`; `last_error` like `InvalidEventError: unsupported event version 2 for order.created`                |
| Redis down                          | Order events still process. Each `product.created` / `product.price_changed` fails at once (no offline queue) or after 200 ms, `attempts + 1`, and is not claimed again until its pause ends: 2 s, then 4, 8, ... 512 s. With the defaults an event dies only after its tenth failure, about 17 minutes into the outage; a shorter outage is ridden out and the event is processed once Redis is back (`main.test.ts` checks that a 100 ms poll does not retry inside the first pause). Stale cache entries live until their 60 s TTL meanwhile, unless the API's own invalidation succeeded. | `warn` `redis connection error` from the client; `outbox event failed` / `dead` with an ioredis message in `last_error`                                              |
| DB down mid-batch                   | A failed query rolls the batch back, `attempts` unchanged. If COMMIT itself is lost, the batch either committed or rolled back; in both cases it is safe because delivery is at-least-once. Ticks keep retrying with backoff: the wait doubles from `2 × POLL_INTERVAL_MS` up to 30 s (never below the poll interval) and drops back to the poll interval after the first successful tick. Redis work and notification lines already done are repeated on the retry.                                                                                                                          | `error` `outbox batch failed` on every failed tick; ticks are spaced by the current backoff, at most max(POLL_INTERVAL_MS, 30 s) apart (password not logged, tested) |
| Two workers running                 | `SKIP LOCKED`: each claims different rows, no waiting, no event handled by both in the same round (tested with two concurrent batches). Global order is no longer strict: worker B may process newer events while A holds older ones.                                                                                                                                                                                                                                                                                                                                                         | Nothing special; both log normally                                                                                                                                   |
| Crash after handling, before commit | Rows unlock, nothing was marked, `attempts` unchanged. The next claim handles them again: the invalidation runs twice and the notification line is logged twice. This is at-least-once delivery. A crash loop never counts as an attempt, so such events never go dead.                                                                                                                                                                                                                                                                                                                       | Duplicate `notification: ...` lines with the same `eventId`                                                                                                          |
| Event reaches max attempts          | The last failure logs `error` `outbox event dead`; the claim filter skips it from then on. It stays unprocessed and stays in the partial index; the cleanup never deletes it. Replay: see the README (reset `attempts` and `next_attempt_at`).                                                                                                                                                                                                                                                                                                                                                | `outbox event dead` line; `processed_at IS NULL AND attempts >= MAX_ATTEMPTS` in SQL                                                                                 |
| Cleanup fails or is slow            | A failed run (DB down) logs and the next run comes one interval later; nothing is half-deleted beyond whole batches. A DELETE never waits on rows another transaction holds. Processed rows just stay longer.                                                                                                                                                                                                                                                                                                                                                                                 | `error` `outbox cleanup failed`; `info` `outbox cleanup finished` with `deleted` otherwise                                                                           |

Ordering: a failed event stays in the queue while later events are processed, so events are not
delivered in strict order. For example, if an order's `order.created` fails once, its later
`order.status_changed` can be handled first. The code does not try to prevent this.

---

## 7. Where to look in the code

| What                                                                               | Where                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Process entry, wiring, signals                                                     | `main.ts`                                                                                                                                                                                                                                                               |
| Env schema and limits                                                              | `config/index.ts`                                                                                                                                                                                                                                                       |
| Shared types (`OutboxRow`, `PendingLogs`, `Handlers`)                              | `types.ts`                                                                                                                                                                                                                                                              |
| Polling loop: failure backoff, cleanup start/stop                                  | `outbox/processing/worker-loop`                                                                                                                                                                                                                                         |
| setTimeout chain: start once, stop aborts, cancels and awaits (loop and cleanup)   | `shared/timer-chain`                                                                                                                                                                                                                                                    |
| Cleanup schedule, batch loop, DELETE SQL                                           | `outbox/processing/cleanup-schedule`, `outbox/processing/cleanup`, `outbox/store/delete-processed`                                                                                                                                                                      |
| Repeat batches until empty                                                         | `outbox/processing/drain`                                                                                                                                                                                                                                               |
| One batch, 30 s transaction, log queue                                             | `outbox/processing/process-batch`                                                                                                                                                                                                                                       |
| Claim SQL                                                                          | `outbox/store/claim-batch`                                                                                                                                                                                                                                              |
| `markProcessed`, `markFailed`, retry pause                                         | `outbox/store/mark-event`                                                                                                                                                                                                                                               |
| Row mapping (snake_case → camelCase)                                               | `outbox/store/outbox-row`                                                                                                                                                                                                                                               |
| Envelope check, supported version                                                  | `events/decode-event`                                                                                                                                                                                                                                                   |
| The four handlers                                                                  | `events/handle-event`                                                                                                                                                                                                                                                   |
| `last_error` text                                                                  | `shared/describe-failure`                                                                                                                                                                                                                                               |
| Real timer behind the loop and the cleanup schedule (tests inject a manual one)    | `shared/system-scheduler`                                                                                                                                                                                                                                               |
| Writing events                                                                     | `packages/core/src/modules/outbox/repositories/outbox`                                                                                                                                                                                                                  |
| Event payload schemas                                                              | `packages/contracts/src/events/index.ts`                                                                                                                                                                                                                                |
| Cache invalidation                                                                 | `packages/core/src/modules/catalog/cache/{catalog,invalidate}`                                                                                                                                                                                                          |
| Redis client settings                                                              | `packages/core/src/platform/cache/redis-client`                                                                                                                                                                                                                         |
| Shutdown handler                                                                   | `packages/core/src/platform/process/lifecycle/{shutdown,shutdown-deps}`                                                                                                                                                                                                 |
| Table, indexes, CHECKs                                                             | `packages/core/prisma/schema.prisma`, `packages/core/prisma/migrations/{*_core,*_db_clock_keyset,*_product_created_event,*_product_created_event_validate,*_outbox_retry_and_cleanup,*_outbox_request_id,*_outbox_request_id_check,*_outbox_request_id_check_validate}` |
| End-to-end process tests (signals, timeouts, DB/Redis down)                        | `main.test.ts`                                                                                                                                                                                                                                                          |
| Batch, retry, rollback, concurrency, drain tests                                   | `outbox/processing/process-batch/index.test.ts`                                                                                                                                                                                                                         |
| Claim SQL, `markProcessed`/`markFailed` tests                                      | `outbox/store/claim-batch/index.test.ts`                                                                                                                                                                                                                                |
| Retry pause boundaries (attempts 1, 2, 9, 10, 100, 2001)                           | `outbox/store/mark-event/index.test.ts`                                                                                                                                                                                                                                 |
| Cleanup SQL, batches, abort                                                        | `outbox/store/delete-processed/index.test.ts`, `outbox/processing/cleanup/index.test.ts`                                                                                                                                                                                |
| Cleanup schedule: start once, cancel, stop waits for a run (manual scheduler)      | `outbox/processing/cleanup-schedule/index.test.ts`                                                                                                                                                                                                                      |
| Loop start/stop, Postgres-down ticks, failure backoff, cleanup scheduling          | `outbox/processing/worker-loop/index.test.ts`                                                                                                                                                                                                                           |
| Timer chain: start once, no overlap, stop aborts/cancels/awaits (manual scheduler) | `shared/timer-chain/index.test.ts`                                                                                                                                                                                                                                      |
