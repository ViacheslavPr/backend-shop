# @orders/business-logic

Business scenarios of Orders Lab as plain functions `(deps, input) => Promise<result>`, with no HTTP.
They take `deps = { prisma: PrismaClient }` from the caller (never create a connection themselves),
check business rules, return domain types (`Date` for time, `number` for money in minor units) and
throw `DomainError` subclasses with a stable `code` that apps map to HTTP. Database errors pass through unchanged.

Spec: [docs/2026-12-09-core-design.md](docs/2026-12-09-core-design.md) (§6).

## Scenarios

| Scenario | Rules |
|---|---|
| `listProducts(deps)` | all products ordered by id |
| `getProduct(deps, { productId })` | missing → `NotFoundError('product')` |
| `createProduct(deps, { name, priceMinor })` | inserts and returns the stored product |
| `updateProductPrice(deps, { productId, priceMinor })` | missing → `NotFoundError('product')`; one transaction: UPDATE + outbox `product.price_changed` {productId, oldPriceMinor, newPriceMinor}; same price → no UPDATE, no event |
| `registerUser(deps, { email, name, password })` | email is already normalized by `RegisterRequest`; passwords are NFC-normalized before hashing and verifying; stores an argon2id hash (library defaults); taken email (also a lost unique-index race) → `EmailTakenError`; returns `User` {id, email, name, createdAt}, never the hash |
| `verifyCredentials(deps, { email, password })` | → `{ userId }`; unknown email, wrong password and an undecodable stored hash (legacy `!legacy-no-password`) → the same `InvalidCredentialsError`; an unknown email is verified against a dummy argon2id hash so it costs the same time |
| `issueRefreshToken(deps, { userId, now })` | new family; token = 32 random bytes base64url (43 chars), only its SHA-256 hex is stored; `expiresAt = now + REFRESH_TOKEN_TTL_MS` (30 days) |
| `rotateRefreshToken(deps, { refreshToken, now })` | takes the family lock (`pg_advisory_xact_lock`), then the token row lock (`SELECT ... FOR UPDATE`), in the same order as `revokeRefreshToken`, so a family revocation never misses a concurrently rotated token; active → revoked at `now`, `replaced_by_id` = new token of the same family with the **same** `expires_at` (absolute lifetime); already rotated (also when expired) → whole family revoked (committed) + `RefreshTokenReusedError`; unknown, expired (`now >= expires_at`) or revoked by logout/reuse detection → `InvalidRefreshTokenError`. Of two concurrent rotations of one token exactly one wins; the loser counts as reuse |
| `createOrder(deps, { userId, idempotencyKey, items })` | → `{ order, replayed }`. Duplicate `productId` lines are merged by summing `quantity`, so a merged line may exceed the per-line request limit of 10000; items sorted by `productId`; `request_hash = computeOrderRequestHash(merged items)` from `@orders/database`. A stored order under (userId, key): same hash → that order re-read as it is now, `replayed: true`, nothing written; other hash → `IdempotencyConflictError`. Otherwise, in one transaction: unknown user → `NotFoundError('user')` (checked first); unknown products → `UnknownProductsError` (every missing id once, ascending); order (CREATED), items at current prices, history `null → CREATED`, outbox `order.created` {orderId, userId, totalMinor, items}. A concurrent request that loses on UNIQUE(user_id, idempotency_key) re-reads in a fresh query and follows the same replay rule |
| `getOrder(deps, { userId, orderId })` | another user's or missing order → the same `NotFoundError('order')`; items sorted by `productId`; `totalMinor` summed in SQL as `bigint`, beyond `Number.MAX_SAFE_INTEGER` → `RangeError` |
| `getOrderStatusHistory(deps, { userId, orderId })` | ownership as `getOrder`; entries sorted by `(changed_at, id)` |
| `listUserOrders(deps, { userId, limit, cursor? })` | → `Page<Order>` {items, nextCursor}; keyset by `(created_at DESC, id DESC)`; fetches `limit + 1` rows, `nextCursor` = cursor of the last item when more exist, else `null` |
| `listOrdersByStatus(deps, { status, limit, cursor? })` | the same paging over every user's orders in `status` |
| `changeOrderStatus(deps, { orderId, toStatus })` | → `Order`. Transitions come from the `ALLOWED_TRANSITIONS` lookup (`CREATED → CONFIRMED`, `CONFIRMED → SHIPPED`; `SHIPPED` is final). The order is read without a lock: missing → `NotFoundError('order')` (checked before the transition); forbidden (including `X → X`) → `InvalidStatusTransitionError {from, to}`, nothing written. Then, in one transaction, a conditional `UPDATE ... WHERE id = :id AND status = :from` (also sets `updated_at`), history `from → to`, outbox `order.status_changed` {orderId, userId, fromStatus, toStatus}. 0 rows updated → the order is re-read: deleted meanwhile → `NotFoundError('order')`, status changed after the read → `ConcurrentModificationError`, so of two concurrent identical changes exactly one applies |
| `revokeRefreshToken(deps, { refreshToken, now })` | logout: revokes the still-active tokens of the token's family at `now` (earlier `revoked_at` kept), also when the token was already rotated; unknown or already revoked → success, nothing changes |

## Building blocks

- `appendOutboxEvent(tx, type, payload)` — validates `payload` with the `@orders/contracts` event schema
  (throws `ZodError` before touching the DB), then inserts a pending `outbox_events` row (version 1)
  inside the caller's transaction. `occurred_at` is not sent by the app: the column default `clock_timestamp()` sets
  it to the database wall time at the insert (not the transaction start), with microsecond precision.
- The same DB default sets `orders.created_at`, `order_status_history.changed_at` and `refresh_tokens.created_at`.
- The `EventEnvelope.occurredAt` mapped from a row is truncated to milliseconds by the pg adapter, so the worker must
  order events by the DB columns `(occurred_at, id)`, not by the envelope time.
- Events about one row are serialized by a row lock: `updateProductPrice` locks the product
  (`SELECT ... FOR NO KEY UPDATE`) before reading it. Concurrent price changes therefore form a chain old → new,
  ordered by `(occurred_at, id)`. `NO KEY UPDATE` does not conflict with the `FOR KEY SHARE` lock of the
  `order_items` foreign-key check, so `createOrder` on that product is not blocked by a price change.
- Cursors (`src/orders/internal/cursor.ts`): `encodeCursor(position)` / `decodeCursor(cursor)` with
  `CursorPosition = { createdAt, id }`, `createdAt` = `YYYY-MM-DDTHH:MM:SS.ffffffZ` (UTC, microseconds, produced in SQL by
  `to_char(created_at AT TIME ZONE 'UTC', …)`). The cursor is opaque base64url JSON; the position is compared in SQL
  as `(created_at, id) < (:createdAt::timestamptz, :id)`, exact to the microsecond. Non-canonical base64url, bad JSON,
  a malformed or impossible time (including year 0000, which PostgreSQL rejects), or an id outside 1..int4 max → `InvalidCursorError`. A cursor is only a position,
  not bound to a query: a foreign one never returns rows outside the query's own filter.
- Errors (`src/shared/errors.ts`): `NotFoundError`, `UnknownProductsError`, `IdempotencyConflictError`,
  `InvalidStatusTransitionError`, `ConcurrentModificationError`, `EmailTakenError`, `InvalidCredentialsError`,
  `InvalidRefreshTokenError`, `RefreshTokenReusedError`, `InvalidCursorError`.

## Testing

Tests run against the real PostgreSQL test database (`orders_test`, `TEST_DATABASE_URL` from
`packages/database/.env`). Start Postgres from the root `compose.yaml`, then:

```sh
pnpm --filter @orders/business-logic test   # global setup: guard + prisma generate + migrate deploy
pnpm --filter @orders/business-logic tsc    # type check
```
