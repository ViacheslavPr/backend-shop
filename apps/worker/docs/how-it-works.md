# Worker: how it works

A step-by-step walkthrough of `apps/worker`, to read together with a colleague. It is about
**processes**: what runs, in which order, and what happens when something breaks.

- The whole system in diagrams: [system walkthrough](../../../packages/core/docs/system-walkthrough.md)
  (section 5 is the one-picture version of this document).
- Env variables, how to run, finding and replaying dead events: [worker README](../README.md) (in Russian).

Paths below are relative to `apps/worker/src` unless they start with `packages/`.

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
  contract schema *before* the INSERT (a bad payload throws a `ZodError` and the caller's
  transaction fails) and always writes `version = 1`.
- **The row.** `outbox_events` (`packages/core/prisma/schema.prisma`, migrations `..._core` and
  `..._db_clock_keyset`): `id` uuid, `type`, `version`, `payload` jsonb, `occurred_at`,
  `processed_at`, `attempts` (default 0), `last_error`.
  - `occurred_at` defaults to `clock_timestamp()`: the time of the INSERT, not of the transaction start.
  - CHECKs: `type` is one of the four known types (`EVENT_TYPES` in `@orders/contracts`; the fourth,
    `product.created`, came with migration `..._product_created_event`, added `NOT VALID` and validated by
    `..._product_created_event_validate`), `version >= 1`, `attempts >= 0`.
  - Partial index `outbox_events_unprocessed_idx` on `(occurred_at, id) WHERE processed_at IS NULL`:
    exactly the claim query's filter and order.
- **Nothing deletes rows.** Processed rows stay in the table. No code in the repo cleans them up.

---

## 2. Startup and shutdown

### Configuration (`config/index.ts`)

| Variable | Range | Default | Used for |
|---|---|---|---|
| `POLL_INTERVAL_MS` | 10..60000 | 1000 | pause between the end of one tick and the start of the next (longer after failed ticks, see section 3) |
| `BATCH_SIZE` | 1..100 | 50 | rows claimed per transaction |
| `MAX_ATTEMPTS` | 1..100 | 5 | failures before an event is dead |
| `SHUTDOWN_TIMEOUT_MS` | 1..600000 | 35000 | how long a graceful stop may take |
| `DATABASE_URL`, `REDIS_URL`, `LOG_LEVEL` | | | see the README |

- Integers must be digits only (`boundedIntegerSchema` in core): `1e3` or ` 50` are rejected.
- `BATCH_SIZE` is capped at 100 because of the transaction timeout (see section 4).
- An invalid config prints the error (never the values) and exits 1 before anything is built
  (`loadConfigOrExit`).

### What `main.ts` builds

```
 loadConfigOrExit(() => loadConfig(process.env))   bad env → print, exit 1
   │
   ├─ createLogger({ service: 'worker', level: LOG_LEVEL })
   ├─ createPrismaClient(DATABASE_URL)               connects on first query;
   │                                                 3 s connect timeout
   ├─ createRedisClient(REDIS_URL, logger)           fail-fast: no offline queue,
   │                                                 no retries, 200 ms command
   │                                                 timeout, 1 s connect timeout,
   │                                                 reconnect every 200 ms..2 s
   ├─ createWorkerLoop({prisma, redis, logger}, {pollIntervalMs, batchSize, maxAttempts})
   ├─ handleShutdownSignals(SIGTERM, SIGINT → shutdown handler)
   ├─ loop.start()                                   first tick after 0 ms
   └─ log "worker started" with the three settings
```

The worker does not check the DB or Redis at startup. If Postgres is down, every tick logs
`outbox batch failed` and the process keeps running (covered by `main.test.ts`).
The 3 s connect timeout also bounds the wait for a free pool slot: when all 10 connections are busy, a query fails
after 3 s instead of queueing, so the batch fails and the loop backs off like on any other database error.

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
                                  scheduleTick schedules nothing │
   2. clearTimeout(next tick)   → an unfired tick never runs     │
   3. await the in-flight tick  → batch commits or rolls back    │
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

---

## 3. The loop (`outbox/processing/worker-loop`, `outbox/processing/drain`)

**A `setTimeout` chain, not `setInterval`.** The next tick is scheduled only after the current
one has finished, so two ticks of one process never overlap, however long a batch takes. With
`setInterval` a slow batch would have a second one started next to it. Calling `start()` twice
does not open a second chain.

**One tick = one `drain`.** `drain` runs `processBatch` and repeats it while all of these hold:

- the batch was full (`claimed === batchSize`), so there may be more;
- the batch had no failed events (`failed === 0`);
- no stop has been requested (checked *between* batches, never inside one).

A batch with a failed event ends the tick. That is deliberate: a bad event at the head of the
queue must not spin the loop in a hot retry; it waits one poll interval.

**A failed tick.** If `drain` throws (in practice a DB error rolled back the batch), the loop logs
`outbox batch failed` at error level with a one-line `error` description, and backs off: after
`n` failed ticks in a row the next tick waits `max(poll, min(poll × 2^n, 30 s))`
(`MAX_FAILURE_BACKOFF_MS`). The wait doubles until it reaches the 30 s cap and then stays there,
so it never overflows; with `POLL_INTERVAL_MS` above the cap (up to 60000) the wait is simply the
poll interval, never shorter. One successful tick resets it to `POLL_INTERVAL_MS`. With the
default poll of 1 s a Postgres outage is retried after 2, 4, 8, 16 s, then every 30 s. `stop()`
during a backoff wait cancels the pending tick. A batch with a failed *event* is not a failed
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
 │ for each row, one at a time:                                                │
 │   decodeEvent(row) ── InvalidEventError ──┐                                 │
 │   handleEvent(...)  ── any error ─────────┤                                 │
 │        │ ok                               ▼                                 │
 │        ▼                                  markFailed: attempts + 1,         │
 │   markProcessed:                          last_error, RETURNING attempts    │
 │   processed_at = clock_timestamp()        │                                 │
 │   queue DEBUG "outbox event processed"    ├─ attempts < max → queue WARN    │
 │                                           │    "outbox event failed"        │
 │                                           └─ attempts = max → queue ERROR   │
 │                                                "outbox event dead"          │
 │   a DB error in claim/mark ─────────────────► throw → whole batch ROLLBACK  │
 └──────────────────────────────────────── COMMIT ─────────────────────────────┘
   │
   ▼  emit queued log lines (only reached after a commit)
   return { claimed, failed }
```

### The transaction and its 30 s timeout

`BATCH_TRANSACTION_TIMEOUT_MS = 30_000`. Prisma's default of 5 s is too short: in the worst case
every event in a batch of 100 waits the full 200 ms Redis command timeout, which is 20 s. The
`BATCH_SIZE` cap of 100 exists to keep that worst case under 30 s. (The 20 s estimate counts
Redis only, not the DB round trips per row.)

The row locks from the claim are held for the whole transaction, including while handlers talk
to Redis.

### The claim query (`outbox/store/claim-batch`)

```sql
SELECT id, type, version, payload, occurred_at, attempts FROM outbox_events
WHERE processed_at IS NULL AND attempts < $maxAttempts
ORDER BY occurred_at, id
LIMIT $batchSize
FOR UPDATE SKIP LOCKED
```

- **Filters:** not processed yet, and not dead. "Dead" is not a column: it is
  `attempts >= MAX_ATTEMPTS` with the *current* setting. Raising `MAX_ATTEMPTS` brings dead
  events back; lowering it silently retires events without a "dead" log line.
- **Order:** oldest first, `id` as the tie-break. Matches the partial index.
- **`FOR UPDATE SKIP LOCKED`:** rows locked by another transaction are skipped, not waited for.
  This is what lets several workers run side by side.

### Each event

1. **Decode** (`events/decode-event`): the row is checked against `EventEnvelope` from
   `@orders/contracts` (uuid id, known type, integer version >= 1, ISO `occurredAt`, payload for
   that type). Then the version must be exactly `SUPPORTED_EVENT_VERSION = 1`. Either failure
   throws `InvalidEventError`; the message has zod paths and messages only, never payload values.
2. **Handle** (`events/handle-event`): dispatch by `type` to one handler (section 5).
3. **Mark** (`outbox/store/mark-event`):
   - success: `processed_at = clock_timestamp()` (only if still null);
   - decode or handler error: `attempts = attempts + 1`, `last_error` = `describeFailure(error)`:
     one line `"<name>: <message>"`, line breaks replaced by spaces, cut to at most 500
     characters (a split surrogate pair is dropped), no stack.
     The new `attempts` decides the log line: below max is a warning (`outbox event failed`),
     at max is an error (`outbox event dead`).

A failed event does not stop the batch: the following rows are still processed.

### What rolls the whole batch back

| Rolls back the batch | Does not |
|---|---|
| any error from the claim, `markProcessed` or `markFailed` (a DB error) | a decode error |
| exceeding the 30 s transaction timeout | a handler error (Redis down included) |
| the process dying before COMMIT | |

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

---

## 5. The event types

Payload schemas: `packages/contracts/src/events/index.ts`. Every event is written with version 1.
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
  `{ notification, eventId, orderId, userId, totalMinor, itemCount }`. `itemCount` is the number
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
  `{ notification, eventId, orderId, userId, fromStatus, toStatus }`.
- **Safe twice:** same as `order.created`.

---

## 6. Failure scenarios

| Situation | What happens | How you would notice |
|---|---|---|
| Bad payload or version != 1 | `InvalidEventError`; `attempts + 1`, `last_error` set; the rest of the batch goes on; the tick ends after this batch. Retried each tick until dead: a bad payload never fixes itself. The DB CHECK already rejects unknown types, and writers validate the payload with Zod. So in practice this means a payload written by hand, or a version-2 row from a newer writer. An unknown type would need the CHECK changed first. | `warn` `outbox event failed`, later `error` `outbox event dead`; `last_error` like `InvalidEventError: unsupported event version 2 for order.created` |
| Redis down | Order events still process. Each `product.created` / `product.price_changed` fails at once (no offline queue) or after 200 ms, `attempts + 1`. Since a failed batch ends the tick, attempts go up about once per poll interval: with the defaults an event is dead after about 5 ticks, i.e. a few seconds of outage. Stale cache entries then live until their 60 s TTL, unless the API's own invalidation succeeded. | `warn` `redis connection error` from the client; `outbox event failed` / `dead` with an ioredis message in `last_error` |
| DB down mid-batch | A failed query rolls the batch back, `attempts` unchanged. If COMMIT itself is lost, the batch either committed or rolled back; in both cases it is safe because delivery is at-least-once. Ticks keep retrying with backoff: the wait doubles from `2 × POLL_INTERVAL_MS` up to 30 s (never below the poll interval) and drops back to the poll interval after the first successful tick. Redis work and notification lines already done are repeated on the retry. | `error` `outbox batch failed` every failed tick, at most every max(POLL_INTERVAL_MS, 30 s) (password not logged, tested) |
| Two workers running | `SKIP LOCKED`: each claims different rows, no waiting, no event handled by both in the same round (tested with two concurrent batches). Global order is no longer strict: worker B may process newer events while A holds older ones. | Nothing special; both log normally |
| Crash after handling, before commit | Rows unlock, nothing was marked, `attempts` unchanged. The next claim handles them again: the invalidation runs twice and the notification line is logged twice. This is at-least-once delivery. A crash loop never counts as an attempt, so such events never go dead. | Duplicate `notification: ...` lines with the same `eventId` |
| Event reaches max attempts | The last failure logs `error` `outbox event dead`; the claim filter skips it from then on. It stays unprocessed and stays in the partial index. Replay: see the README. | `outbox event dead` line; `processed_at IS NULL AND attempts >= MAX_ATTEMPTS` in SQL |

Ordering: a failed event stays in the queue while later events are processed, so events are not
delivered in strict order. For example, if an order's `order.created` fails once, its later
`order.status_changed` can be handled first. The code does not try to prevent this.

---

## 7. Where to look in the code

| What | Where |
|---|---|
| Process entry, wiring, signals | `main.ts` |
| Env schema and limits | `config/index.ts` |
| Shared types (`OutboxRow`, `PendingLogs`, `Handlers`) | `types.ts` |
| setTimeout chain, start/stop, failure backoff | `outbox/processing/worker-loop` |
| Repeat batches until empty | `outbox/processing/drain` |
| One batch, 30 s transaction, log queue | `outbox/processing/process-batch` |
| Claim SQL | `outbox/store/claim-batch` |
| `markProcessed`, `markFailed` | `outbox/store/mark-event` |
| Row mapping (snake_case → camelCase) | `outbox/store/outbox-row` |
| Envelope check, supported version | `events/decode-event` |
| The four handlers | `events/handle-event` |
| `last_error` text | `shared/describe-failure` |
| Writing events | `packages/core/src/modules/outbox/repositories/outbox` |
| Event payload schemas | `packages/contracts/src/events/index.ts` |
| Cache invalidation | `packages/core/src/modules/catalog/cache/{catalog,invalidate}` |
| Redis client settings | `packages/core/src/platform/cache/redis-client` |
| Shutdown handler | `packages/core/src/platform/process/lifecycle/{shutdown,shutdown-deps}` |
| Table, index, CHECKs | `packages/core/prisma/schema.prisma`, `packages/core/prisma/migrations/*_core` |
| End-to-end process tests (signals, timeouts, DB/Redis down) | `main.test.ts` |
| Batch, retry, rollback, concurrency, drain tests | `outbox/processing/process-batch/index.test.ts` |
| Claim SQL, `markProcessed`/`markFailed` tests | `outbox/store/claim-batch/index.test.ts` |
| Loop start/stop, Postgres-down ticks, failure backoff | `outbox/processing/worker-loop/index.test.ts` |
