# Orders Lab — этап 1. База данных: ER-диаграмма и ответы

> Миграция №2 (`core`, подпроект core) добавила таблицы `outbox_events`, `refresh_tokens` и колонки
> `users.password_hash`, `orders.idempotency_key`, `orders.request_hash` — см. раздел
> [«Миграция №2»](#миграция-2-core). Дизайн: [core-design §5](../../business-logic/docs/2026-12-09-core-design.md).

Дизайн и решения: [2026-12-09-stage1-db-design.md](./2026-12-09-stage1-db-design.md).
SQL-примеры (запускаются на seed): [stage-1-queries.sql](./stage-1-queries.sql).

## ER-диаграмма

Типы соответствуют реальной миграции (`id` — `SERIAL`, время — `timestamptz`, деньги — `integer` в копейках).

```mermaid
erDiagram
    users ||--o{ orders : "1:N places"
    users ||--o{ refresh_tokens : "1:N owns"
    refresh_tokens |o--o| refresh_tokens : "replaced_by"
    orders ||--|{ order_items : "1:N contains"
    products ||--o{ order_items : "1:N appears in"
    orders ||--|{ order_status_history : "1:N has"

    users {
        int id PK
        text email UK
        text name
        text password_hash
        timestamptz created_at
    }
    products {
        int id PK
        text name
        int price_minor
        timestamptz created_at
        timestamptz updated_at
    }
    orders {
        int id PK
        int user_id FK
        text idempotency_key "UK (user_id, idempotency_key)"
        text request_hash
        order_status status
        timestamptz created_at
        timestamptz updated_at
    }
    order_items {
        int order_id PK,FK
        int product_id PK,FK
        int quantity
        int unit_price_minor
    }
    order_status_history {
        int id PK
        int order_id FK
        order_status from_status
        order_status to_status
        timestamptz changed_at
    }
    refresh_tokens {
        uuid id PK
        int user_id FK
        uuid family_id
        text token_hash UK
        timestamptz expires_at
        timestamptz created_at
        timestamptz revoked_at
        uuid replaced_by_id FK
    }
    outbox_events {
        uuid id PK
        text type
        int version
        jsonb payload
        timestamptz occurred_at
        timestamptz processed_at
        int attempts
        text last_error
    }
```

## Связи

| Связь | Тип | Удаление |
|---|---|---|
| users → orders | 1:N (обратно orders → users: N:1) | RESTRICT |
| orders → order_items | 1:N (обратно N:1) | CASCADE |
| products → order_items | 1:N (обратно N:1) | RESTRICT |
| orders → order_status_history | 1:N (обратно N:1) | CASCADE |
| orders ↔ products | N:M через `order_items` | — |
| users → refresh_tokens | 1:N (обратно N:1) | CASCADE |
| refresh_tokens → refresh_tokens (`replaced_by_id`) | N:1, цепочка ротаций | SET NULL |

`order_items` — связующая таблица с PK `(order_id, product_id)`: один товар — одна строка в заказе,
дубликат `(order_id, product_id)` отклоняется PK; объединение в `quantity` — задача приложения. Её собственные атрибуты (`quantity`, `unit_price_minor`)
описывают именно факт покупки.

Правило «у заказа есть хотя бы одна позиция и одна запись истории» на диаграмме показано связями
`|{` (по спецификации, §5/§10), но это правило приложения: БД его не форсирует, заказ без позиций или
без истории она примет.

CHECK-ограничения: `products.price_minor >= 0`, `order_items.quantity > 0`,
`order_items.unit_price_minor >= 0`. Prisma-схема их не выражает, они дописаны вручную в SQL миграции.

## Миграция №2 (core)

- `users.password_hash text NOT NULL` — argon2id-хеш. Dev-пароли seed (`anna-dev-password`,
  `boris-dev-password`) — **только для разработки**, см. README.
- `orders.idempotency_key text NOT NULL`, `orders.request_hash text NOT NULL`, UNIQUE
  `(user_id, idempotency_key)`. Seed: ключи `seed-order-1..3`, хеш — SHA-256 канонического JSON позиций.
- `refresh_tokens` — хранится только SHA-256 токена (`token_hash` UNIQUE); индексы `(user_id)`,
  `(family_id)`. `replaced_by_id` — следующий токен в цепочке ротации.
- `outbox_events` — события для worker. CHECK (вручную в SQL): `type` ∈ {`order.created`,
  `order.status_changed`, `product.price_changed`}, `version >= 1`, `attempts >= 0`. Частичный
  индекс `outbox_events_unprocessed_idx (occurred_at, id) WHERE processed_at IS NULL`.
- `id` новых таблиц — `uuid` с default `gen_random_uuid()` на стороне БД.
- Существующие строки при миграции получают маркеры: `'legacy-order-<id>'`, `'legacy'`,
  `'!legacy-no-password'`; `pnpm db:seed` заменяет их нормальными данными. Seed также очищает
  `outbox_events` и `refresh_tokens`.

## Цена на момент покупки

`products.price_minor` — актуальная цена, она меняется. В `order_items.unit_price_minor` цена
копируется в момент оформления заказа и больше не меняется. Сумма заказа всегда считается из
`order_items`, поэтому изменение цены товара не затрагивает старые заказы.

На seed это видно по мыши: после создания заказов её цена изменена с 1 990,00 ₽ (199000) на
2 490,00 ₽ (249000), а в заказе 1 в `unit_price_minor` по-прежнему 199000 (запрос Q2).

## Статусы

Enum `order_status`: `CREATED`, `CONFIRMED`, `SHIPPED`.

Текущий статус хранится в `orders.status`, каждая смена — отдельной строкой в `order_status_history`
(`from_status` равен NULL у первой записи). Оба изменения делаются в одной транзакции. Инвариант:
`orders.status` равен `to_status` последней (по `changed_at`, затем `id`) записи истории заказа.
На этапе 1 его соблюдает seed; правила переходов появятся в `business-logic`.

## Ответы на вопросы для обсуждения

### 1. Почему заказ и позиции хранятся отдельно?

Это нормализация. У заказа N позиций, и его атрибуты (пользователь, статус, даты) не должны
дублироваться в каждой строке позиции: иначе их пришлось бы менять в нескольких местах, а смена
статуса могла бы оставить заказ в противоречивом состоянии. Между заказами и товарами связь N:M,
которая в реляционной модели выражается только отдельной таблицей `order_items`. В ней же живут
атрибуты самой связи: количество и цена на момент покупки.
Запрос: **Q2** в [stage-1-queries.sql](./stage-1-queries.sql) — позиции заказа 1 отдельно от заказа,
с данными товара через JOIN.

### 2. Как получить все заказы пользователя?

Фильтр по `user_id` с сортировкой от новых к старым; запрос опирается на индекс
`orders(user_id, created_at DESC)`. Позиции присоединяются через `LEFT JOIN` (заказ без позиций не
пропадает), сумма считается с приведением к `bigint`, чтобы не переполнить `integer`.
Запрос: **Q1** в [stage-1-queries.sql](./stage-1-queries.sql) — на seed для `anna@example.com`
возвращает заказ 2 (2499000) и заказ 1 (897000).

Эквивалент на Prisma:

```ts
prisma.order.findMany({
  where: { userId },
  include: { items: true },
  orderBy: { createdAt: 'desc' },
});
```

Сумму в этом варианте считает код приложения по `items`; для агрегатов на стороне БД — SQL выше.

### 3. Что будет со стоимостью старого заказа при смене цены товара?

Ничего. Сумма берётся из `order_items.unit_price_minor`, а не из `products.price_minor`. Запрос
**Q2** показывает на seed: мышь в заказе 1 — 199000 при текущей цене 249000; сумма заказа 1
остаётся 897000 (Q1).

### 4. Зачем отдельно хранить историю статусов?

`orders.status` хранит только текущее значение и перезаписывается, прошлое теряется. История даёт
аудит, ответ на вопрос «когда заказ отгрузили», основу для SLA-метрик и разбора инцидентов.
Запрос: **Q3** — история заказа 1 из трёх записей (CREATED → CONFIRMED → SHIPPED). Для выборки
заказов по текущему статусу история не нужна, достаточно колонки `orders.status` (**Q4**: заказы
в статусе `CONFIRMED`, на seed — заказ 3).
