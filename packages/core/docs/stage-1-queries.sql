-- Orders Lab, этап 1. SQL-примеры к ответам из stage-1-database.md.
-- Запуск (из корня монорепо, БД поднята и заполнена seed):
--   docker compose exec -T postgres psql -U orders -d orders < packages/database/docs/stage-1-queries.sql
-- Суммы и цены — в копейках (_minor).

-- Q1. Все заказы пользователя anna@example.com с суммой, новые сверху.
-- Опирается на индекс orders(user_id, created_at DESC).
-- bigint-приведение защищает от переполнения integer при суммировании.
-- Ожидаемый результат на seed:
--   order_id | status  | total_minor
--   ---------+---------+------------
--          2 | CREATED |    2499000
--          1 | SHIPPED |     897000
SELECT o.id AS order_id,
       o.status,
       COALESCE(SUM(oi.quantity::bigint * oi.unit_price_minor), 0) AS total_minor
FROM users u
JOIN orders o ON o.user_id = u.id
LEFT JOIN order_items oi ON oi.order_id = o.id
WHERE u.email = 'anna@example.com'
GROUP BY o.id, o.status, o.created_at
ORDER BY o.created_at DESC;

-- Q2. Позиции заказа 1: цена на момент покупки против текущей цены товара.
-- Ожидаемый результат на seed:
--   product    | quantity | price_at_purchase_minor | current_price_minor
--   -----------+----------+-------------------------+---------------------
--   Клавиатура |        1 |                  499000 |              499000
--   Мышь       |        2 |                  199000 |              249000
SELECT p.name AS product,
       oi.quantity,
       oi.unit_price_minor AS price_at_purchase_minor,
       p.price_minor AS current_price_minor
FROM order_items oi
JOIN products p ON p.id = oi.product_id
WHERE oi.order_id = 1
ORDER BY oi.product_id;

-- Q3. История статусов заказа 1 в порядке смены.
-- Ожидаемый результат на seed: 3 строки
--   from_status | to_status |       changed_at
--   ------------+-----------+------------------------
--               | CREATED   | 2026-12-01 10:00:00+00
--   CREATED     | CONFIRMED | 2026-12-01 12:00:00+00
--   CONFIRMED   | SHIPPED   | 2026-12-02 09:00:00+00
SELECT from_status, to_status, changed_at
FROM order_status_history
WHERE order_id = 1
ORDER BY changed_at, id;

-- Q4. Заказы в статусе CONFIRMED (по текущему orders.status, без истории).
-- Ожидаемый результат на seed:
--   order_id | user_id
--   ---------+---------
--          3 |       2
SELECT id AS order_id, user_id
FROM orders
WHERE status = 'CONFIRMED'
ORDER BY id;
