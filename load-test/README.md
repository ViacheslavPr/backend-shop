# Load test

A load regression of both APIs on 100k rows per table, run by hand with [k6](https://k6.io) (not part of CI). It runs
on its own compose project, `orders-load`, with its own containers, volume and database (`orders_load`). The dev stack
and the test database are never touched (the apps get their own `:load` image tags too): `seed.sql` truncates every table and refuses any database but `orders_load`.

| File                | What it is                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `compose.load.yaml` | Override of the root `compose.yaml`: ports 5435 / 6382 / 3020 / 3021, rate limits at the max |
| `seed.sql`          | 100k users, products, orders, items, outbox events and refresh tokens (history ~170k)        |
| `regression.js`     | k6 scenarios over every route of both APIs, with correctness checks and latency thresholds   |

## Run

Needs k6 (written against 0.48; newer versions run it too) and Docker Compose 2.24.4+ (`!override`). Nothing in CI
checks `compose.load.yaml`: after renaming a service in `compose.yaml`, rename it here too. From the repository root:

```sh
# once: the stack's secrets (gitignored)
printf 'JWT_SECRET=%s\nPRIVATE_API_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > load-test/.env

docker compose -p orders-load --env-file load-test/.env -f compose.yaml -f load-test/compose.load.yaml --profile apps up -d --build
docker compose -p orders-load exec -T redis redis-cli FLUSHALL
docker compose -p orders-load exec -T postgres psql -q -U orders -d orders_load < load-test/seed.sql

set -a && . load-test/.env && set +a
k6 run load-test/regression.js                                  # steady, 3 min
SKIP=catalog_list k6 run load-test/regression.js                # without GET /products (see finding 1)
SKIP=catalog_list PROFILE=stress k6 run load-test/regression.js # ramps 2x, 4x, 8x

docker compose -p orders-load --profile apps down               # stop; the volume stays for the next run
```

Every seeded user's password is `LoadTest-Passw0rd!`. The scenarios (requests per second at the `load` profile):
`catalog_item` 200, `catalog_list` 1, `buyer_reads` 100, `buyer_orders` 20 (1 in 10 replayed with the same
`idempotency-key`), `auth_session` 5 (login, refresh, reuse of the spent token, logout), `register` 2, `office_reads` 30,
`office_status` 5, `office_catalog` 3. A run fails on more than 1% failed requests, failed checks, or a p95 over its
scenario's threshold.

## Results, 2026-12-15

Docker Desktop on one Mac (10 CPU), k6 on the same machine.

1. **`GET /products` has no pagination.** At 100k products it answers 13.7 MB: 1.2 s from the database, 0.46 s from the
   cache. At 1 request per second it blocks the public-api event loop: the p95 of every other route goes from ~10 ms to
   1-2 s. Each price change or new product drops the cached list, so the next request builds it again.
2. **Steady load, without `catalog_list`:** ~750 rps for 3 min, 139.7k requests, 0 failed. p95: product 9.5 ms, buyer
   reads 9.8 ms, `POST /orders` 26 ms, auth 33 ms, back-office reads 6 ms, status change 12 ms, catalog writes 15 ms.
3. **The knee is ~1.2-1.4k rps.** Past it the pg pool runs out (its size is pg's default of 10 and not configurable):
   503 `timeout exceeded when trying to connect` and P2028. Cache commands time out on event-loop lag while Redis stays
   under 35% CPU. At 8x, 27% of requests fail.
4. **No load shedding:** under overload some requests got no answer within k6's 60 s timeout; the queue grows instead
   of failing fast.
5. **Warn logs grow with the overload:** ~100k `slow redis command` and ~85k `slow query` lines in one stress run.
6. **Integrity held** under stress: every order has its items, history and exactly one `order.created` event; every
   status change made during the run its `order.status_changed` event; the outbox drained with no errors (queries
   below). The services recovered by
   themselves after the load stopped.
7. **`refresh_tokens` only grows:** one stress run (3.5 min) added ~5.4k rows; expired rows are never deleted.

The integrity queries, run after a stress run (the seed's own rows end at history id 169929 and order id 100000):

```sh
docker compose -p orders-load exec -T postgres psql -U orders -d orders_load -At <<'SQL'
SELECT 'orders without items', count(*) FROM orders o WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id);
SELECT 'new orders without order.created', count(*) FROM orders o WHERE o.id > 100000 AND NOT EXISTS
  (SELECT 1 FROM outbox_events e WHERE e.type = 'order.created' AND (e.payload->>'orderId')::int = o.id);
SELECT 'duplicate order.created', count(*) FROM
  (SELECT payload->>'orderId' FROM outbox_events WHERE type = 'order.created' GROUP BY 1 HAVING count(*) > 1) x;
SELECT 'status differs from last history row', count(*) FROM orders o JOIN LATERAL (SELECT to_status FROM
  order_status_history h WHERE h.order_id = o.id ORDER BY changed_at DESC, id DESC LIMIT 1) h ON true WHERE h.to_status <> o.status;
SELECT 'run status changes without event', count(*) FROM order_status_history h WHERE h.id > 169929
  AND h.from_status IS NOT NULL AND NOT EXISTS (SELECT 1 FROM outbox_events e WHERE e.type = 'order.status_changed'
  AND (e.payload->>'orderId')::int = h.order_id AND e.payload->>'toStatus' = h.to_status::text);
SELECT 'outbox pending / with error', count(*) FILTER (WHERE processed_at IS NULL) || ' / ' ||
  count(*) FILTER (WHERE last_error IS NOT NULL) FROM outbox_events;
SQL
```

Every count is 0 when integrity holds.
