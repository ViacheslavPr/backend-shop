-- Fills every table of the load-test database with 100k rows (order_status_history gets ~170k: the CONFIRMED and
-- SHIPPED steps of the orders that took them). TRUNCATES EVERY TABLE FIRST. Run it only through the command in
-- load-test/README.md; the guard below refuses any database but orders_load (the dev and test databases included).
-- Every user's password is LoadTest-Passw0rd! (PASSWORD in regression.js): the hash below is its argon2id hash.
-- random() must stay in a FROM-subquery per row: an uncorrelated LATERAL (SELECT random()) is evaluated once per
-- statement, which gives every row the same value.
\set ON_ERROR_STOP on
SELECT current_database() = 'orders_load' AS is_load_db \gset
\if :is_load_db
\else
  DO $$ BEGIN RAISE EXCEPTION 'refused: seed.sql runs only against the orders_load database'; END $$;
\endif
\timing on
BEGIN;
SELECT setseed(0.42);
TRUNCATE users, products, orders, order_items, order_status_history, outbox_events, refresh_tokens
  RESTART IDENTITY CASCADE;
INSERT INTO users (email, name, password_hash, created_at)
SELECT 'load-user-' || i || '@example.test', 'Load User ' || i, '$argon2id$v=19$m=19456,t=2,p=1$T/RqB0HgvC79z7ACUZn5Zg$9SB2fRsUOkxyMJeGBDAeVUi3UCJUuCw4oA0JKTgW+z8',
       -- Registered before the oldest order (orders go back 180 days).
       now() - interval '180 days' - (random() * interval '185 days')
FROM generate_series(1, 100000) AS i;

INSERT INTO products (name, price_minor, created_at, updated_at)
SELECT 'Load Product ' || i, 100 + floor(random() * 99900)::int, t, t
FROM (SELECT i, now() - (random() * interval '365 days') AS t FROM generate_series(1, 100000) AS i) x;

-- Skewed: a few users own many orders (random()^3 favours low ids). Status mix 50/30/20.
CREATE TEMP TABLE seed_orders AS
SELECT i,
       1 + floor(power(random(), 3) * 100000)::int AS user_id,
       1 + floor(random() * 100000)::int AS product_id,
       1 + floor(random() * 5)::int AS quantity,
       CASE WHEN r < 0.5 THEN 'CREATED' WHEN r < 0.8 THEN 'CONFIRMED' ELSE 'SHIPPED' END::order_status AS status,
       now() - (random() * interval '180 days') AS created_at
FROM (SELECT i, random() AS r FROM generate_series(1, 100000) AS i) x;

INSERT INTO orders (id, user_id, idempotency_key, request_hash, status, created_at, updated_at)
SELECT i, user_id, 'seed-' || i, md5(i::text), status, created_at, created_at FROM seed_orders;
SELECT setval(pg_get_serial_sequence('orders', 'id'), 100000);

INSERT INTO order_items (order_id, product_id, quantity, unit_price_minor)
SELECT s.i, s.product_id, s.quantity, p.price_minor FROM seed_orders s JOIN products p ON p.id = s.product_id;

-- The initial entry of every order, then the CONFIRMED and SHIPPED steps of the orders that took them.
INSERT INTO order_status_history (order_id, from_status, to_status, changed_at)
SELECT i, NULL::order_status, 'CREATED'::order_status, created_at FROM seed_orders
UNION ALL
SELECT i, 'CREATED'::order_status, 'CONFIRMED'::order_status, created_at + interval '1 hour'
FROM seed_orders WHERE status <> 'CREATED'
UNION ALL
SELECT i, 'CONFIRMED'::order_status, 'SHIPPED'::order_status, created_at + interval '1 day'
FROM seed_orders WHERE status = 'SHIPPED';

-- order.created for every order, processed within the last hour (inside the 168 h retention, so cleanup keeps them).
INSERT INTO outbox_events (type, version, payload, occurred_at, processed_at, attempts, next_attempt_at)
SELECT 'order.created', 1,
       jsonb_build_object('orderId', s.i, 'userId', s.user_id, 'totalMinor', s.quantity * p.price_minor,
         'items', jsonb_build_array(jsonb_build_object(
           'productId', s.product_id, 'quantity', s.quantity, 'unitPriceMinor', p.price_minor))),
       t, t + interval '1 second', 1, t
FROM (SELECT *, now() - random() * interval '1 hour' AS t FROM seed_orders) s JOIN products p ON p.id = s.product_id;

-- One session per user: 40% expired, 20% revoked, the rest live.
INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, created_at, revoked_at)
SELECT i, gen_random_uuid(), encode(sha256(('seed-token-' || i)::bytea), 'hex'),
       expires_at,
       expires_at - interval '30 days', -- REFRESH_TOKEN_TTL_DAYS
       CASE WHEN r >= 0.4 AND r < 0.6 THEN now() - (now() - (expires_at - interval '30 days')) / 2 END
FROM (
  SELECT i, r,
         CASE WHEN r < 0.4 THEN now() - random() * interval '60 days' ELSE now() + random() * interval '30 days' END
           AS expires_at
  FROM (SELECT i, random() AS r FROM generate_series(1, 100000) AS i) x
) y;
COMMIT;
ANALYZE;
SELECT 'users' t, count(*) FROM users UNION ALL SELECT 'products', count(*) FROM products
UNION ALL SELECT 'orders', count(*) FROM orders UNION ALL SELECT 'order_items', count(*) FROM order_items
UNION ALL SELECT 'order_status_history', count(*) FROM order_status_history
UNION ALL SELECT 'outbox_events', count(*) FROM outbox_events
UNION ALL SELECT 'refresh_tokens', count(*) FROM refresh_tokens;
