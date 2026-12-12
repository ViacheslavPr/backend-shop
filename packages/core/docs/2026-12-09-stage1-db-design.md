# Orders Lab — этап 1. Дизайн базы данных

Дата: 2026-12-09
Статус: утверждён (2026-12-09)

## 1. Зачем

Учебный проект Orders Lab: интернет-магазин, на котором шаг за шагом отрабатывается бэкенд-стек
(Node.js, TypeScript, Fastify, Zod, PostgreSQL, Prisma, Redis, воркеры, Docker).
Этап 1 — спроектировать базу данных: пользователь просматривает товары, оформляет заказ из нескольких
товаров, смотрит историю заказов и историю смены статусов.

Результат этапа по заданию — ER-диаграмма пяти таблиц с полями, ключами и связями плюс ответы на
вопросы для обсуждения. Поскольку стек выбран, дизайн сразу фиксируется в рабочем коде
(Prisma-схема, миграция, seed), чтобы следующие этапы строились на нём, а не на рисунке.

## 2. Цели, не-цели, анти-цели

**Цели**
- Пять таблиц: `users`, `products`, `orders`, `order_items`, `order_status_history`.
- Поля, типы, PK/FK, ограничения целостности.
- ER-диаграмма (Mermaid) с обозначением 1:N, N:1 и N:M.
- Цена и количество на момент покупки сохраняются в позиции заказа.
- Статусы `CREATED`, `CONFIRMED`, `SHIPPED`.
- Seed: 2 пользователя, 3 товара, 3 заказа (с историей статусов).
- Письменные ответы на 4 вопроса для обсуждения + SQL-примеры к ним.
- База поднимается одной командой (`docker compose up`), миграция и seed применяются командами pnpm.

**Не-цели (этап 1)**
- `apps/*` (public-api, private-api, worker), пакеты `contracts`, `business-logic`, `cache`, `logger`.
- Аутентификация, пароли, корзина, оплата, склад/остатки, мультивалютность, мягкое удаление.
- Бизнес-правила переходов статусов в коде (это `business-logic`, следующий этап).

**Анти-цели (провал, даже если «работает»)**
- Стоимость старого заказа меняется при изменении цены товара.
- `orders.status` и последняя запись истории могут разойтись в seed-данных.
- Деньги во float/numeric-рублях вместо целых копеек.
- Схема, которую нельзя пересоздать с нуля командами из README.

## 3. Ограничения и версии

Самые свежие стабильные версии на 2026-12-09:

| Что | Версия |
|---|---|
| Node.js | 26.15 LTS (локально через nvm, default) |
| TypeScript | 7.0.x |
| pnpm | 12.28.x (`packageManager` в корневом package.json) |
| Prisma: `prisma`, `@prisma/client`, `@prisma/adapter-pg` | 7.10.1 (стабильная; 8.0 — RC «Prisma Next», не берём) |
| PostgreSQL | 19 (`postgres:19-alpine`) |
| Vitest | 5.1.x |
| Docker Desktop | 4.102 (Engine 29.10.1, Compose v5.8.1) |

Политика версий (решение пользователя): везде последние **стабильные** версии, без RC/beta.
Документация Prisma задаёт только нижние границы (PostgreSQL ≥ 15, TypeScript ≥ 5.9), верхних нет —
поэтому первый шаг плана: проверить совместимость связки на практике (generate, migrate, запрос через
adapter-pg, `tsc`). Если что-то не работает — остановиться и вынести вопрос пользователю, а не
откатывать версии молча.

Prisma 7 особенности, которые надо учесть при реализации (проверить по актуальной документации
через Context7 на этапе плана): `prisma.config.ts`, генератор `prisma-client` с явным `output`,
подключение через driver adapter `@prisma/adapter-pg`.

## 4. Подходы (как хранить текущий статус)

| | Подход | Плюсы | Минусы |
|---|---|---|---|
| **A** | `orders.status` + `order_status_history`, обе пишутся в одной транзакции | Текущий статус — обычная колонка: фильтр/сортировка/индекс, простой Prisma `where` | Дублирование; согласованность держит код |
| B | Только история, текущий = последняя запись | Один источник правды | «Заказы в статусе X» — `DISTINCT ON`/подзапрос, в Prisma — raw SQL |
| C | Как A, синхронизация триггером | Целостность гарантирует БД | Триггер в ручной SQL-миграции, Prisma о нём не знает, логика уезжает из `business-logic` |

**Выбран A** (решение пользователя). Инвариант: `orders.status` всегда равен `to_status` последней
(по `changed_at`, затем `id`) записи истории этого заказа. На этапе 1 его соблюдает seed; на следующих
этапах — сервис в `business-logic`, меняющий статус только внутри транзакции.

## 5. Схема данных

Соглашения: в БД — `snake_case` (таблицы во множественном числе), в Prisma-моделях — `camelCase`
через `@map`/`@@map`. Время — `timestamptz` (`DateTime @db.Timestamptz(6)`). Деньги — целые копейки
(`Int`, суффикс `_minor`), одна валюта (RUB), колонку валюты не заводим.

Почему `Int`, а не `BigInt` для денег: Prisma отдаёт `BigInt` как JS `bigint`, который не сериализуется
в JSON без доработок. `Int` (до 2 147 483 647 коп. ≈ 21,4 млн ₽ за единицу) достаточно для учебного
магазина. При агрегации сумм приводить к `bigint` (`SUM(quantity::bigint * unit_price_minor)`),
чтобы не словить переполнение `integer`.

### users
| Поле | Тип | Ограничения |
|---|---|---|
| id | integer identity | PK |
| email | text | NOT NULL, UNIQUE |
| name | text | NOT NULL |
| created_at | timestamptz | NOT NULL, default now() |

### products
| Поле | Тип | Ограничения |
|---|---|---|
| id | integer identity | PK |
| name | text | NOT NULL |
| price_minor | integer | NOT NULL, CHECK (price_minor >= 0) — актуальная цена |
| created_at | timestamptz | NOT NULL, default now() |
| updated_at | timestamptz | NOT NULL, обновляется Prisma (`@updatedAt`) |

### orders
| Поле | Тип | Ограничения |
|---|---|---|
| id | integer identity | PK |
| user_id | integer | NOT NULL, FK → users.id, ON DELETE RESTRICT |
| status | enum `order_status` (`CREATED`,`CONFIRMED`,`SHIPPED`) | NOT NULL, default `CREATED` |
| created_at | timestamptz | NOT NULL, default now() |
| updated_at | timestamptz | NOT NULL, `@updatedAt` |

Индекс: `(user_id, created_at DESC)` — история заказов пользователя.

### order_items
| Поле | Тип | Ограничения |
|---|---|---|
| order_id | integer | FK → orders.id, ON DELETE CASCADE |
| product_id | integer | FK → products.id, ON DELETE RESTRICT |
| quantity | integer | NOT NULL, CHECK (quantity > 0) |
| unit_price_minor | integer | NOT NULL, CHECK (unit_price_minor >= 0) — цена на момент покупки |

PK: `(order_id, product_id)`. Следствие: один товар — одна строка в заказе; повторное добавление
увеличивает `quantity`. Индекс: `(product_id)` — в каких заказах встречается товар (PK покрывает
только поиск по `order_id`).

### order_status_history
| Поле | Тип | Ограничения |
|---|---|---|
| id | integer identity | PK |
| order_id | integer | NOT NULL, FK → orders.id, ON DELETE CASCADE |
| from_status | order_status | NULL для первой записи (создание заказа) |
| to_status | order_status | NOT NULL |
| changed_at | timestamptz | NOT NULL, default now() |

Индекс: `(order_id, changed_at)`.

CHECK-ограничения Prisma-схема не выражает — они дописываются вручную в SQL первой миграции
(`prisma migrate dev --create-only`, правка, затем применение).

### ER-диаграмма

```mermaid
erDiagram
    users ||--o{ orders : "1:N places"
    orders ||--|{ order_items : "1:N contains"
    products ||--o{ order_items : "1:N appears in"
    orders ||--|{ order_status_history : "1:N has"

    users {
        int id PK
        text email UK
        text name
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
```

Связи:
- users → orders: One-to-Many (обратно orders → users: Many-to-One).
- orders → order_status_history: One-to-Many.
- orders ↔ products: Many-to-Many через `order_items` (каждая сторона — 1:N к `order_items`).
- order_items → orders / products: Many-to-One.

## 6. Seed-данные

Идемпотентный seed (очищает таблицы и вставляет заново), всё в одной транзакции:

- Пользователи: Анна (`anna@example.com`), Борис (`boris@example.com`).
- Товары: Клавиатура 4 990,00 ₽, Мышь 1 990,00 ₽, Монитор 24 990,00 ₽.
- Заказы:
  1. Анна — клавиатура ×1 + мышь ×2, статус `SHIPPED`, история CREATED → CONFIRMED → SHIPPED.
  2. Анна — монитор ×1, статус `CREATED`, история: одна запись (NULL → CREATED).
  3. Борис — мышь ×1 + монитор ×2, статус `CONFIRMED`, история CREATED → CONFIRMED.
- После создания заказов цена мыши меняется на 2 490,00 ₽ — чтобы на данных было видно, что
  `unit_price_minor` в старых заказах остался 1 990,00 ₽.

Даты истории — реалистичные, возрастающие в пределах заказа.

## 7. Ответы на вопросы для обсуждения

Отдельный документ `packages/database/docs/stage-1-database.md` с ER-диаграммой и ответами:
1. Почему заказ и позиции хранятся отдельно — нормализация: заказ имеет N позиций; атрибуты заказа
   (пользователь, статус, даты) не дублируются по строкам; связь N:M orders↔products.
2. Как получить все заказы пользователя — `WHERE user_id = $1 ORDER BY created_at DESC` (+ JOIN позиций,
   SUM суммы), опирается на индекс `(user_id, created_at)`. Плюс эквивалент на Prisma.
3. Что будет со стоимостью старого заказа при смене цены — ничего: сумма считается из
   `order_items.unit_price_minor`, а не из `products.price_minor`. Демонстрируется на seed.
4. Зачем отдельно хранить историю статусов — аудит, «когда отгрузили», SLA, разбор инцидентов;
   `orders.status` хранит только текущее значение и перезаписывается.

Плюс `packages/database/docs/stage-1-queries.sql` — запросы к ответам, запускаемые на seed-данных.

## 8. Структура и команды

Правило (решение пользователя): всё, что относится к одному сервису/пакету, лежит внутри него —
Dockerfile, `.env.example`, тесты, README, документация, миграции. В корне — только общее для
монорепо. База общая для `public-api`, `private-api` и `worker`, поэтому её схема — отдельный пакет
`packages/database` (решение пользователя: вариант 1, не database-per-service).

Корень монорепо — текущая директория `shop/` (пакеты в namespace `@orders/*`):

```
shop/
├── compose.yaml              # только postgres на этом этапе
├── pnpm-workspace.yaml       # apps/*, packages/*
├── package.json              # packageManager pnpm@12, engines node>=26, общие скрипты
├── .nvmrc                    # 26
├── tsconfig.base.json
└── packages/
    └── database/             # @orders/database
        ├── README.md         # как поднять БД, применить миграции, seed, тесты
        ├── .env.example      # DATABASE_URL
        ├── prisma/schema.prisma
        ├── prisma/migrations/
        ├── prisma.config.ts
        ├── src/seed.ts
        ├── src/client.ts     # экспорт PrismaClient для будущих apps
        ├── test/             # Vitest-интеграционные тесты
        └── docs/             # этот дизайн, stage-1-database.md (ER + ответы), stage-1-queries.sql
```

Команды (имена — на усмотрение реализации): поднять БД, применить миграции, seed, сброс, тесты.

## 9. Проверка (тесты Vitest против реальной БД из compose)

- Миграция применяется на пустую БД, seed проходит, количество строк: 2/3/3.
- Дубликат `(order_id, product_id)` отклоняется.
- `quantity = 0` и отрицательная цена отклоняются (CHECK).
- Удаление товара, который есть в заказе, отклоняется (RESTRICT); удаление заказа каскадно удаляет
  позиции и историю.
- После смены цены товара сумма заказа 1 Анны не меняется.
- Для каждого заказа `orders.status` = `to_status` последней записи истории.

Окружение проверено 2026-12-09: Docker Desktop 4.102 (Engine 29.10.1, Compose v5.8.1) работает,
Node 26.15 — default в nvm. Локальный PostgreSQL вне Docker не ставим.

## 10. Решения, принятые без отдельного обсуждения (проверить при чтении)

- Составной PK `order_items (order_id, product_id)` — задан условием задачи.
- Деньги — `Int` в копейках, не `BigInt` (причина в §5).
- `orders.user_id` и `order_items.product_id` — `ON DELETE RESTRICT`; позиции и история удаляются
  каскадно вместе с заказом.
- Seed: `orders.created_at` совпадает с `changed_at` первой записи истории.
- «Хотя бы одна позиция/запись истории» на ER-диаграмме — документация; в БД не форсируется
  (триггеры отвергнуты вместе с подходом C).

## 11. Решения, оставленные исполнителю

- Точные имена pnpm-скриптов, структура tsconfig, способ запуска seed (tsx / node --experimental-strip-types).
- Тестовая БД: отдельная база в том же контейнере или сброс перед прогоном.
- Git: репозиторий не инициализирован; `git init` и коммиты — только по запросу пользователя.
