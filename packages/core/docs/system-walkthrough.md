# Orders Lab: how the system works

A walkthrough in diagrams, to read together. Each diagram is followed by a few lines on what to look at.
Every name in here is a real file or function. Paths are relative to the repo root.

---

## 1. The big picture

```
   Shop users (web/mobile)                     Back office (internal tools)
            │  HTTPS, Bearer JWT                          │  HTTPS, x-api-key
            ▼                                             ▼
   ┌──────────────────┐                         ┌───────────────────┐
   │  apps/public-api │                         │ apps/private-api  │
   │  auth, products, │                         │ products (write), │
   │  my orders       │                         │ all orders,status │
   └───┬──────────┬───┘                         └───┬───────────┬───┘
       │ reads    │ read-through                    │ writes    │ invalidate
       │ writes   │ cache                           │           │ cache keys
       ▼          ▼                                 ▼           ▼
   ┌───────────────────────────── PostgreSQL ─────────────────────────┐   ┌────────┐
   │ users, refresh_tokens, products, orders, order_items,            │   │ Redis  │
   │ order_status_history, outbox_events                              │   │ cache  │
   └───────────────────────────────┬──────────────────────────────────┘   └───▲────┘
                                   │ polls outbox_events                      │
                           ┌───────▼────────┐   invalidates product cache     │
                           │  apps/worker   ├─────────────────────────────────┘
                           │  outbox loop   ├──► logs "notification: …" (stand-in for email/push)
                           └────────────────┘
```

- **Three processes, one database.** Every app uses `@orders/core` for business rules, and `@orders/contracts` holds the Zod shapes of every request, response and event.
- **The apps contain no business rules.** A route only parses the request, calls a core service, and maps the result to a DTO.
- **Redis is only a cache.** If Redis is down, reads fall back to Postgres and log a warning. Nothing fails.

---

## 2. What happens to one HTTP request

```
 request ──► Fastify (createHttpApp, packages/core/src/platform/http/app/create-http-app)
               │
               ├─ request-id: take valid x-request-id from the client, or generate a UUID
               │              → echoed back in the response header and in every log line
               ▼
            route handler (apps/<api>/src/routes/<name>/index.ts)
               │ 1. authenticate      public: Bearer JWT (15 min)   private: x-api-key hook on the whole scope
               │ 2. parseRequest(Schema, request.body | query | params | headers)   ← Zod, from contracts/core
               │ 3. call a service    createOrder(deps, input) …                    ← @orders/core
               │ 4. map               toOrderDto(order)                             ← contract shape
               ▼
            200/201 JSON
               ╳  anything thrown
               ▼
            error handler (platform/http/errors/error-handler)
               DomainError ─► status from DOMAIN_ERROR_STATUS (404, 409, 422, …)
               Zod error   ─► 400 VALIDATION_FAILED with details.issues
               unknown     ─► 500 INTERNAL (logged, never leaked)
               ▼
            application/problem+json  { type, title, status, code, requestId, details? }
```

- **Errors have one shape everywhere:** `ProblemDetails` in `packages/contracts/src/shared/problem`. Clients switch on `code`, not on the message text.
- **The order of the steps matters.** Auth runs before parsing, so a caller without credentials gets 401, never 400.

---

## 3. Placing an order (idempotent)

```
 POST /orders   Authorization: Bearer …   Idempotency-Key: k1   { items: [{productId, quantity}] }
   │
   ▼  createOrder (packages/core/src/modules/orders/services/order)
   │  merge duplicate productIds, compute requestHash of the items
   │
   │  ┌──────────────────────── one DB transaction ───────────────────────────┐
   │  │ order with (userId, k1) exists?                                       │
   │  │   ├─ yes, same requestHash      → return it, replayed = true  ──► 200 │
   │  │   ├─ yes, different requestHash → IdempotencyConflictError    ──► 409 │
   │  │   └─ no:                                                              │
   │  │        user exists?                         no → 401 (deleted user)   │
   │  │        snapshot current prices of products  missing → 422             │
   │  │        INSERT order + order_items (prices frozen in the order)        │
   │  │        history: null → CREATED                                        │
   │  │        outbox: order.created                                          │
   │  └────────────────────────────────────────────────── commit ──► 201 ────┘
   │
   └─ two identical requests at the same moment?
        the loser hits UNIQUE(user_id, idempotency_key) → re-reads the winner's order
        → same hash: 200 replay   different hash: 409
```

- **Retries are safe.** A client may resend the same request with the same key any number of times and gets one order.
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
 POST /orders/:id/status  (private-api)  { status: "CONFIRMED" }
   │  changeOrderStatus (modules/orders/services/order-status), one transaction:
   │   read current status ─► allowed? ─► UPDATE … WHERE status = <what we read>
   │                                         │
   │                          0 rows updated ┤ order gone      → 404
   │                                         └ status changed  → 409 CONCURRENT_MODIFICATION
   │   history: CREATED → CONFIRMED
   │   outbox:  order.status_changed
   ▼
 200 order
```

- **Two operators click "confirm" at the same time.** One wins. The other gets 409 and does not write a second history row.
- **Allowed moves:** `ALLOWED_TRANSITIONS` in `modules/orders/entities/order-status`.

---

## 5. Events: transactional outbox → worker

```
  any service transaction                     apps/worker (every pollInterval)
 ┌────────────────────────────┐             ┌──────────────────────────────────────────────┐
 │ business rows              │             │ BEGIN                                        │
 │ + INSERT outbox_events     │  commit     │ SELECT … WHERE processed_at IS NULL          │
 │   (type, payload, version) ├────────────►│        AND attempts < max                    │
 └────────────────────────────┘             │   ORDER BY occurred_at, id LIMIT batch       │
                                            │   FOR UPDATE SKIP LOCKED   ← many workers OK │
                                            │ for each event:                              │
                                            │   decode (Zod, contracts/events)             │
                                            │   handle:                                    │
                                            │     product.price_changed → invalidate cache │
                                            │     order.created         → notification log │
                                            │     order.status_changed  → notification log │
                                            │   ok   → processed_at = now                  │
                                            │   fail → attempts + 1, last_error            │
                                            │          (attempts = max → "dead", stop)     │
                                            │ COMMIT                                       │
                                            └──────────────────────────────────────────────┘
```

- **Why an outbox?** The event is saved in the same transaction as the change. If the change commits, the event is guaranteed to exist. There is no "saved the order but lost the message" case.
- **Delivery is at least once.** An event can run twice, so handlers must be safe to repeat: they only write logs or delete cache keys.
- **Many workers can run side by side.** `SKIP LOCKED` keeps two workers from taking the same event.

---

## 6. Product cache and why it never serves a stale price for long

```
 public-api  GET /products/:id                         private-api  PATCH /products/:id/price
   │ cachedProduct(…) = readThrough                      │ updateProductPrice: lock row, UPDATE,
   │                                                     │   outbox product.price_changed  (one tx)
   ▼                                                     │ invalidateProduct(id)  ← right away
 MGET  generation, product:<id>                          ▼
   ├─ hit  → return cached                            MULTI
   └─ miss → load from Postgres                         SET  generation = new random UUID
            store ONLY IF generation is unchanged       DEL  product:<id>, product list
            (Lua script: compare-and-set)             EXEC
                                                         ▲
                     worker, on product.price_changed ───┘  (second invalidation = safety net)
```

- **The race this prevents:**
  1. Reader A loads the old price.
  2. The admin changes the price and the cache is cleared.
  3. A stores the old price back into the cache.

  The generation token changed in step 2, so A's store in step 3 is refused.
- **Invalidation happens twice.** The API does it right after the write. The worker does it again from the event, in case the API's attempt failed because Redis was down.

---

## 7. Login and refresh tokens

```
 POST /auth/login {email, password}
   verifyCredentials: argon2id; unknown email and wrong password look identical (same error, same time)
   ▼
   access token  = JWT, 15 min, stateless            refresh token = random, stored in DB,
                                                     family F1, expires 30 days after login
```

```
 POST /auth/refresh  with R1                               (one transaction, row locked)
   R1 active?            → issue R2 (same family F1, same expiry), mark R1 "replaced by R2"
   R1 already replaced?  → REUSE: someone has a stolen copy → revoke the whole family F1 → 401
   R1 expired/revoked?   → 401

   family F1:  R1 ──replaced──► R2 ──replaced──► R3 (active)
                ▲
                └── presented again = theft signal → F1 revoked, every device of that login must log in again

 POST /auth/logout with any token of F1 → revoke F1 (unknown token: still 204, reveals nothing)
```

- **Rotation never extends the 30 days.** A login lives at most 30 days, however often it refreshes.

---

## 8. How the code is laid out

```
packages/contracts      Zod shapes only (HTTP + events). Also used by the frontend.
        ▲
packages/core
  src/modules/<catalog|auth|orders|outbox>/
        services/<name>/       business rules, owns the transaction
        repositories/<name>/   the only code that talks SQL / Prisma
        entities/<name>/       domain types + pure rules (e.g. ALLOWED_TRANSITIONS)
        mappers/<name>/        entity → DTO
        cache/<name>/          cache keys + read-through / invalidate
  src/platform/             Fastify app, errors, logger, db client, env, shutdown (no business words)
  src/shared/               domain errors, pagination cursor
  src/seams/                tests of joints between modules
        ▲
apps/public-api  apps/private-api  apps/worker      wiring only: config, routes, auth, loop

 module edges:   orders ──► catalog ──► outbox
                 orders ──────────────► outbox          auth → nothing
 every unit = a folder:  services/order/index.ts + index.test.ts (+ tests/<flow>.test.ts)
```

---

## 9. Coming next: API documentation (OpenAPI)

```
 the same Zod schema ──► parseRequest (validates, as today)
                    └──► routes/operations ──► buildOpenApiDocument ──► OpenAPI 3.1
                                                                          │
                     public-api:  /docs (Swagger UI) + /openapi.json ◄────┤
                     private-api: /openapi.json behind x-api-key     ◄────┘
                     apps/<api>/openapi.json committed, so API changes show in PR diffs

 tests keep it honest: every route documented, every test response checked against the document
```

Plan: `packages/core/docs/2026-12-12-openapi-plan.md`.
