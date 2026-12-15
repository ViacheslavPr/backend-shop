# Load test

A load regression of both APIs on 100k rows per table, run by hand with [k6](https://k6.io) (not part of CI). It runs
on its own compose project, `orders-load`, with its own containers, volume and database (`orders_load`). The dev stack
and the test database are never touched: `seed.sql` truncates every table and refuses any database but `orders_load`.

| File                | What it is                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `compose.load.yaml` | Override of the root `compose.yaml`: ports 5435 / 6382 / 3020 / 3021, rate limits at the max |
| `seed.sql`          | 100k users, products, orders, items, outbox events and refresh tokens (history ~170k)        |
| `regression.js`     | k6 scenarios over every route of both APIs, with correctness checks and latency thresholds   |

## Run

From the repository root:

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
   status change its `order.status_changed` event; the outbox drained with no errors. The services recovered by
   themselves after the load stopped.
7. **`refresh_tokens` only grows:** ~5.4k new rows in 4 min of auth load; expired rows are never deleted.
