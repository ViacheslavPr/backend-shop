# @orders/database

Схема PostgreSQL, миграции и seed для Orders Lab (Prisma 7). Общая база для `public-api`,
`private-api` и `worker`.

## Требования

- Node 26 (через nvm, версия в `.nvmrc`)
- pnpm 12
- Docker (Postgres 19 из корневого `compose.yaml`, порт хоста 5433)

## Запуск

Команды выполняются из корня монорепо, по порядку:

```bash
pnpm install
cp packages/database/.env.example packages/database/.env
pnpm db:generate  # Prisma Client: он в .gitignore, а migrate в Prisma 7 его не генерирует
pnpm db:up        # Postgres; создаются базы orders (dev) и orders_test (тесты)
pnpm db:migrate   # применить миграции к dev-базе (prisma migrate dev)
pnpm db:seed      # 2 пользователя, 3 товара, 3 заказа (см. предупреждение ниже)
pnpm test         # интеграционные тесты против orders_test
pnpm db:down      # остановить Postgres (данные сохраняются в volume)
```

> **Внимание:** `pnpm db:seed` идемпотентен, но работает как «очистить и заполнить заново»: сначала
> `TRUNCATE ... RESTART IDENTITY CASCADE` стирает все строки dev-базы, затем вставляются seed-данные.
> Не запускайте его на базе с нужными данными.

### Dev-пароли (только для разработки)

Seed хранит у пользователей только argon2id-хеш пароля. Пароли для входа в dev-окружении:

| Email | Пароль |
|---|---|
| `anna@example.com` | `anna-dev-password` |
| `boris@example.com` | `boris-dev-password` |

Это публичные dev-only значения: нигде, кроме локальной dev-базы, их использовать нельзя.

Заказы seed получают ключи идемпотентности `seed-order-1..3` и `request_hash` — SHA-256 (hex)
канонического JSON позиций `[{"productId","quantity"}]`, отсортированного по `productId`.
Хеш считает экспорт `computeOrderRequestHash(items)` — его же использует `createOrder` в `@orders/business-logic`
(дубли `productId` функция не объединяет: это делает вызывающий код до хеширования).

### Миграция №2 (`core`) на существующей dev-базе

Миграция добавляет `outbox_events`, `refresh_tokens`, `users.password_hash`,
`orders.idempotency_key` и `orders.request_hash`. Уже существующие строки заполняются маркерами:
`idempotency_key = 'legacy-order-<id>'`, `request_hash = 'legacy'`,
`password_hash = '!legacy-no-password'` (не argon2-хеш: такой пользователь войти не может).
Чтобы получить нормальные данные, после `pnpm db:migrate` выполните `pnpm db:seed`.

### Миграция №3 (`db_clock_keyset`)

- `outbox_events.occurred_at`, `refresh_tokens.created_at`, `order_status_history.changed_at` и
  `orders.created_at` получают default `clock_timestamp()`: время ставит база в момент INSERT (не начало
  транзакции), с точностью до микросекунд; Prisma эти поля на клиенте не заполняет. `products`/`users.created_at`
  остаются `CURRENT_TIMESTAMP`.
- Индексы для keyset-пагинации: `orders_user_id_created_at_id_idx (user_id, created_at DESC, id DESC)` и
  `orders_status_created_at_id_idx (status, created_at DESC, id DESC)`; `orders_user_id_created_at_idx`
  удалён (префикс нового индекса).
- pg-адаптер отдаёт `Date` с точностью до миллисекунд, поэтому порядок событий outbox определяется по колонкам
  `(occurred_at, id)` в SQL, а не по `occurredAt` в конверте события.

В CI и на чистой базе вместо `db:migrate` используйте `pnpm db:deploy` (`prisma migrate deploy`).

## Переменные окружения

В `packages/database/.env`:

- `DATABASE_URL` — dev-база `orders`;
- `TEST_DATABASE_URL` — тестовая база `orders_test`. Тесты используют только её, dev-базу не трогают.

## Тестовая инфраструктура для других пакетов

- `@orders/database/testing` — `testDatabaseUrl`, `testPrisma`, `truncateAll()` (TRUNCATE всех
  таблиц), `prepareTestDatabase()`, `captureRejection`, `toDbErrorInfo`, тип `DbErrorInfo`.
  Только для тестов: при импорте загружает `packages/database/.env`, проверяет тестовую базу и
  перенаправляет `process.env.DATABASE_URL` на `TEST_DATABASE_URL`. Требует сгенерированный
  Prisma Client.
- `@orders/database/testing/prepare` — только `prepareTestDatabase()` (guard имени и живого
  `current_database()`, `prisma generate`, `prisma migrate deploy` на `TEST_DATABASE_URL`). Не
  импортирует Prisma Client, поэтому подходит для Vitest global setup на чистом клоне.

## Сброс баз

- `pnpm db:reset` — полный сброс dev-базы и повторное применение миграций (`prisma migrate reset --force`).
  Внимание: запускается без подтверждения и безвозвратно удаляет все данные dev-базы.
- `pnpm --filter @orders/database db:reset:test` — ручной сброс тестовой базы; запускается только
  пользователем вручную, тесты и автоматические скрипты его не вызывают.
- Пересоздать всё с нуля вместе с volume: `docker compose down -v`, затем команды из раздела «Запуск».
  Внимание: `-v` удаляет все данные Postgres.

## Документация

- [Дизайн этапа 1](docs/2026-12-09-stage1-db-design.md)
- [ER-диаграмма и ответы на вопросы](docs/stage-1-database.md)
- [SQL-примеры](docs/stage-1-queries.sql):
  `docker compose exec -T postgres psql -U orders -d orders < packages/database/docs/stage-1-queries.sql`
