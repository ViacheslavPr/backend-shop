# Orders Lab — этап 1: база данных. План реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Поднять PostgreSQL в Docker и реализовать в пакете `@orders/database` пять таблиц (Prisma-схема + миграция с CHECK), seed и документацию этапа 1, всё покрыто интеграционными тестами Vitest.

**Architecture:** pnpm-монорепо в `shop/`. Корень содержит только общее (compose, workspace, tsconfig.base). Всё, что относится к БД — схема, миграции, seed, клиент, тесты, docs, env-пример, init-скрипт Postgres — внутри `packages/database`. Тесты идут против отдельной базы `orders_test` в том же контейнере.

**Tech Stack:** Node 26.15, TypeScript 7.0, pnpm 12.28, Prisma 7.10.1 (`prisma`, `@prisma/client`, `@prisma/adapter-pg`), pg 8.23, PostgreSQL 19 (`postgres:19-alpine`), Vitest 5.1, tsx 4.23, dotenv 18.

**Spec:** `packages/database/docs/2026-12-09-stage1-db-design.md`

## Global Constraints

- Версии: последние **стабильные** (без RC/beta). Перед установкой сверить `npm view <pkg> version`; если вышла новая стабильная — брать её. Если связка несовместима — **остановиться и спросить пользователя**, не откатывать молча.
- Prisma 7: `prisma.config.ts` (`defineConfig` из `prisma/config`), генератор `provider = "prisma-client"` с явным `output`, клиент только через `new PrismaPg({ connectionString })`. Перед кодом сверяться с документацией Prisma 7 (Context7 `/prisma/web`).
- Всё, что относится к пакету, лежит в `packages/database/`. В корне — только `compose.yaml`, `pnpm-workspace.yaml`, `package.json`, `.nvmrc`, `.gitignore`, `tsconfig.base.json`.
- БД: `snake_case`, таблицы во множественном числе; Prisma-модели `camelCase` через `@map`/`@@map`. Время — `@db.Timestamptz(6)`. Деньги — `Int`, копейки, суффикс `Minor`/`_minor`.
- **Git: коммиты не делать** (решение пользователя). Шагов commit в плане нет.
- Пакетный namespace: `@orders/*`.
- **Тесты — реальные, не поверхностные** (требование пользователя): только против настоящего PostgreSQL из compose, без моков БД/Prisma; негативный тест проверяет конкретную причину отказа и неизменность данных после отказа; у каждого ограничения есть позитивная граница; данные сравниваются полным снимком, а не счётчиками; структура БД проверяется через `information_schema`/`pg_catalog`. Тест сначала должен упасть по правильной причине.
- Код и тесты пишут агенты из Task 0 по их правилам; ревью — агентом-ревьюером оттуда же.

## Review Focus

1. Seed запускается повторно — результат тот же (2/3/3, те же суммы), без ошибок уникальности → тест в Task 2.
2. Сумма большого заказа выходит за `int4` (1000 × 2 499 000 коп.) — подсчёт суммы не должен падать с overflow → тест в Task 2.
3. Один товар дважды в одном заказе → ошибка составного PK, а не тихая вторая строка → тест в Task 1.
4. Удаление пользователя с заказами → отказ (RESTRICT), заказы не пропадают → тест в Task 1.
5. Две записи истории с одинаковым `changed_at` — «последней» считается запись с большим `id` → тест инварианта в Task 2 сортирует по `(changed_at, id)`.

---

## File Structure

```
shop/
├── .claude/agents/            # code-writer, test-writer, code-reviewer (Task 0)
├── .gitignore                 # уже есть
├── .nvmrc                     # уже есть (26)
├── package.json               # private, packageManager pnpm@12.28.0, engines node>=26, скрипты-прокси
├── pnpm-workspace.yaml        # packages: [apps/*, packages/*]
├── tsconfig.base.json         # strict, ES2024+, module/moduleResolution nodenext
├── compose.yaml               # сервис postgres
└── packages/database/
    ├── package.json           # @orders/database, scripts, deps
    ├── tsconfig.json          # extends ../../tsconfig.base.json
    ├── .env.example           # DATABASE_URL, TEST_DATABASE_URL
    ├── README.md
    ├── prisma.config.ts
    ├── vitest.config.ts
    ├── docker/initdb/01-create-test-db.sql
    ├── prisma/schema.prisma
    ├── prisma/migrations/<ts>_init/migration.sql
    ├── src/client.ts          # createPrismaClient
    ├── src/index.ts           # публичный экспорт пакета
    ├── src/order-total.ts     # getOrderTotalMinor
    ├── src/seed.ts            # seed() + CLI-вход
    ├── src/seed-data.ts       # данные seed (пользователи, товары, заказы)
    ├── generated/prisma/      # Prisma Client (gitignored)
    ├── test/global-setup.ts   # guard + prisma generate + migrate deploy на orders_test
    ├── test/db-guard.ts       # проверка, что тесты идут в *_test, а не в dev-базу
    ├── test/test-env.ts       # loadPackageEnv, requireEnv
    ├── test/db-error.ts       # captureDbError, captureRejection
    ├── test/helpers.ts        # testPrisma, truncateAll
    ├── test/schema.test.ts
    ├── test/seed.test.ts
    └── docs/
        ├── 2026-12-09-stage1-db-design.md   # spec (есть)
        ├── 2026-12-09-stage1-db-plan.md     # этот план
        ├── stage-1-database.md
        └── stage-1-queries.sql
```

---

### Task 0: Агенты с правилами написания кода и тестов (до любого кода)

**Files:**
- Create: `.claude/agents/code-writer.md`, `.claude/agents/test-writer.md`, `.claude/agents/code-reviewer.md`
- Create: `.claude/skills/{project-conventions,clean-code,typescript-rules,real-tests}/SKILL.md` — правила вынесены в скиллы; агенты подключают их через поле `skills:` во frontmatter (содержимое загружается в контекст агента при старте)

| Агент | Скиллы |
|---|---|
| test-writer | project-conventions, real-tests, typescript-rules |
| code-writer | project-conventions, clean-code, typescript-rules |
| code-reviewer | все четыре |

Агенты — общие для всего монорепо, поэтому лежат в корне (`shop/.claude/agents/`). Формат —
Markdown с frontmatter Claude Code (`name`, `description`, `tools`, `model`); перед созданием сверить
формат с документацией Claude Code. Тело — правила. **Текст правил согласуется с пользователем до
Task 1.**

- `test-writer` — пишет тесты до кода. Правила: требования к тестам из Global Constraints; Vitest; AAA-структура; одно поведение на тест, имя теста описывает поведение; никаких моков БД; `it.each` для табличных случаев; тест обязан упасть до реализации и причина падения фиксируется; без `skip`/`only`/`todo`; без снапшот-файлов (`toMatchSnapshot`) — ожидаемые данные пишутся явно.
- `code-writer` — пишет минимальный код, чтобы тесты прошли. Правила: TypeScript strict, без `any` и `as` (кроме сгенерированного кода); ESM; именованные экспорты; файлы по одной ответственности; правило размещения (всё своё — внутри пакета); версии — последние стабильные; Prisma 7 API сверять с документацией; не менять тесты, чтобы они прошли — только сообщить, если тест неверен; деньги — целые копейки.
- `code-reviewer` — проверяет задачу после выполнения на соответствие спеке, плану и правилам двух других агентов; отдельно ищет поверхностные тесты (проверка только `rejects`/счётчиков, отсутствие проверки состояния после отказа, отсутствие границ). Только читает, не правит.

- [ ] **Step 1:** Написать черновики трёх агентов и показать пользователю.
- [ ] **Step 2:** Внести правки пользователя. Проверка: `/agents` в Claude Code показывает три агента проекта.

---

### Task 1: Монорепо, Postgres в Docker, схема и миграция с ограничениями

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `compose.yaml`
- Create: `packages/database/{package.json,tsconfig.json,.env.example,prisma.config.ts,vitest.config.ts}`
- Create: `packages/database/docker/initdb/01-create-test-db.sql`
- Create: `packages/database/prisma/schema.prisma`, `packages/database/prisma/migrations/*_init/migration.sql`
- Create: `packages/database/src/{client.ts,index.ts}`
- Test: `packages/database/test/{global-setup.ts,helpers.ts,schema.test.ts}`

**Interfaces:**
- Produces:
  - `createPrismaClient(connectionString?: string): PrismaClient` — по умолчанию `process.env.DATABASE_URL`; бросает `Error("DATABASE_URL is not set")`, если строки нет.
  - `src/index.ts` реэкспортирует `createPrismaClient`, `PrismaClient`, `OrderStatus`, `Prisma` из сгенерированного клиента.
  - Модели Prisma: `User`, `Product`, `Order`, `OrderItem`, `OrderStatusHistory`; enum `OrderStatus { CREATED CONFIRMED SHIPPED }` (`@@map("order_status")`). Поля — как в §5 спеки, в camelCase: `priceMinor`, `unitPriceMinor`, `userId`, `orderId`, `productId`, `fromStatus`, `toStatus`, `changedAt`, `createdAt`, `updatedAt`.
  - `test/helpers.ts`: `testPrisma: PrismaClient` (на `TEST_DATABASE_URL`), `truncateAll(): Promise<void>` (`TRUNCATE users, products, orders, order_items, order_status_history RESTART IDENTITY CASCADE`).
  - pnpm-скрипты пакета: `db:generate`, `db:migrate` (migrate dev), `db:deploy` (migrate deploy), `db:reset`, `db:reset:test` (запускает только пользователь вручную), `db:seed`, `test`.
  - Корневые скрипты: `db:up` (`docker compose up -d --wait`), `db:down` (`docker compose down`), и прокси через `pnpm --filter @orders/database <script>` для `db:generate`, `db:migrate`, `db:deploy`, `db:reset`, `db:seed`, `test`.

Кто что делает: Step 1 (каркас) — `code-writer`; Step 2–3 (тесты, `vitest.config.ts`, `test/**`) — `test-writer`; Step 4–5 — `code-writer`; затем `code-reviewer`. В Task 2 и 3 — тот же порядок без каркаса.

- [ ] **Step 1: Каркас монорепо и Postgres**

`compose.yaml`: сервис `postgres`, образ `postgres:19-alpine`, `POSTGRES_USER=orders`, `POSTGRES_PASSWORD=orders`, `POSTGRES_DB=orders`, порт `5433:5432` (чтобы не конфликтовать с локальным Postgres), named volume `pgdata`, healthcheck `pg_isready -U orders`, том `./packages/database/docker/initdb:/docker-entrypoint-initdb.d:ro`. Init-скрипт создаёт `orders_test`.

`.env.example`:
```
DATABASE_URL=postgresql://orders:orders@localhost:5433/orders
TEST_DATABASE_URL=postgresql://orders:orders@localhost:5433/orders_test
```
Скопировать в `packages/database/.env`.

Run: `pnpm install && pnpm db:up && docker compose exec postgres psql -U orders -lqt | cut -d'|' -f1`
Expected: в списке есть `orders` и `orders_test`; `docker compose ps` — `healthy`.

- [ ] **Step 2: Написать падающие тесты схемы** — `test/schema.test.ts`

Каждый тест начинается с `truncateAll()` и создаёт минимальные данные через `testPrisma`.

Правило для каждого негативного теста: (1) проверяется **конкретная** причина отказа — Prisma-код
(`P2002`, `P2003`) и/или имя нарушенного constraint из `meta`/сообщения, а не просто `rejects`;
(2) после отказа перечитывается состояние БД и проверяется, что **ничего не изменилось**
(строк столько же, значения прежние); (3) рядом — позитивный тест на **граничное** значение,
которое должно проходить.

`describe('order_items composite key')`
```ts
it('rejects the same product twice in one order')     // 2-й create (orderId, productId) → P2002, meta.target содержит order_id и product_id; в заказе ровно 1 позиция с исходными quantity/unitPriceMinor
it('allows the same product in different orders')     // 2 заказа × один товар → обе позиции существуют
```
`describe('CHECK constraints')` — `it.each` по таблице случаев:
```ts
// [таблица, поле, значение, ожидание]
// order_items.quantity: 0 → reject 'order_items_quantity_check'; -1 → reject; 1 → ok
// order_items.unit_price_minor: -1 → reject 'order_items_unit_price_minor_check'; 0 → ok
// products.price_minor: -1 → reject 'products_price_minor_check'; 0 → ok; 2147483647 → ok; 2147483648 → reject (выход за int4)
// update существующей строки на недопустимое значение тоже отклоняется, исходное значение сохраняется
```
`describe('foreign keys')`
```ts
it('rejects order for non-existent user')             // P2003; orders пуст
it('rejects item for non-existent product / order')   // P2003 для каждого; order_items пуст
it('refuses to delete a product used in an order')    // P2003; товар и позиция на месте, unitPriceMinor не изменился
it('refuses to delete a user who has orders')         // P2003; пользователь и его заказы на месте
it('allows deleting a product never ordered')         // ok
it('deleting an order cascades to items and history, but not to products/users') // позиции и история заказа = 0; позиции/история ДРУГОГО заказа целы; товары и пользователь целы
```
`describe('defaults and uniqueness')`
```ts
it('new order defaults to CREATED; createdAt/updatedAt set by DB')  // status CREATED; даты в пределах ±5 с от now
it('updatedAt changes on update, createdAt does not')
it('rejects duplicate user email')                    // P2002, target email; пользователей 1
it('rejects status outside enum via raw SQL')         // $executeRaw UPDATE orders SET status='DELIVERED' → ошибка invalid input value for enum order_status
```
`describe('physical schema')` — проверка реальной структуры через `information_schema`/`pg_catalog`, а не через Prisma:
```ts
it('columns have expected types and nullability')     // по каждой таблице: точный список колонок и data_type (integer, text, timestamp with time zone, USER-DEFINED order_status), is_nullable; from_status nullable, to_status NOT NULL
it('primary keys')                                    // order_items PK = (order_id, product_id); остальные (id)
it('FK delete rules')                                 // pg_constraint.confdeltype: orders.user_id 'r', order_items.product_id 'r', order_items.order_id 'c', order_status_history.order_id 'c'
it('indexes exist')                                   // pg_indexes: orders(user_id, created_at DESC), order_items(product_id), order_status_history(order_id, changed_at), users(email) unique
it('enum order_status has exactly CREATED, CONFIRMED, SHIPPED in this order')
```

`vitest.config.ts`: `globalSetup: './test/global-setup.ts'`, `fileParallelism: false` (одна общая БД). `global-setup.ts` загружает `.env`, проверяет guard (имя базы из `TEST_DATABASE_URL` оканчивается на `_test`, отличается от dev, и живой `current_database()` совпадает), затем запускает `prisma generate` и `prisma migrate deploy` с `DATABASE_URL=TEST_DATABASE_URL`. Reset тестовой базы не выполняется: `db:reset:test` запускает только пользователь вручную.

- [ ] **Step 3: Запустить — убедиться, что падают**

Run: `pnpm --filter @orders/database test`
Expected: FAIL — нет сгенерированного клиента / нет миграций.

- [ ] **Step 4: Схема, миграция, клиент**

`schema.prisma` — по §5 спеки: PK `Int @id @default(autoincrement())`; `OrderItem` — `@@id([orderId, productId])`; FK `Order.user` и `OrderItem.product` — `onDelete: Restrict`; `OrderItem.order` и `OrderStatusHistory.order` — `onDelete: Cascade`; `User.email @unique`; индексы `Order @@index([userId, createdAt(sort: Desc)])`, `OrderItem @@index([productId])`, `OrderStatusHistory @@index([orderId, changedAt])`; `updatedAt @updatedAt`; `fromStatus OrderStatus?`.

Миграция: `pnpm --filter @orders/database exec prisma migrate dev --name init --create-only`, затем дописать в конец `migration.sql`:
```sql
ALTER TABLE "products"    ADD CONSTRAINT "products_price_minor_check"          CHECK ("price_minor" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_check"          CHECK ("quantity" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_unit_price_minor_check"  CHECK ("unit_price_minor" >= 0);
```
Затем `pnpm db:migrate` (применить к `orders`).

`client.ts` — `createPrismaClient` по Interfaces.

- [ ] **Step 5: Тесты проходят + проверка совместимости версий**

Run: `pnpm --filter @orders/database test && pnpm --filter @orders/database exec tsc --noEmit`
Expected: все тесты `schema.test.ts` passed, 0 skipped; `tsc` без ошибок. Если падение вызвано несовместимостью Prisma 7.10 с PostgreSQL 19 или TypeScript 7 — **стоп, сообщить пользователю** с текстом ошибки.

Run: `pnpm --filter @orders/database exec prisma migrate status`
Expected: `Database schema is up to date!`

---

### Task 2: Seed и подсчёт суммы заказа

**Files:**
- Create: `packages/database/src/seed.ts`, `packages/database/src/order-total.ts`
- Modify: `packages/database/src/index.ts` (экспорт `seed`, `getOrderTotalMinor`), `packages/database/prisma.config.ts` (`migrations.seed`, если поддерживается Prisma 7; иначе скрипт `db:seed` = `tsx src/seed.ts`)
- Test: `packages/database/test/seed.test.ts`

**Interfaces:**
- Consumes: `createPrismaClient`, `testPrisma`, `truncateAll` из Task 1.
- Produces:
  - `type SeedResult = { users: { anna: number; boris: number }; products: { keyboard: number; mouse: number; monitor: number }; orders: [number, number, number] }`
  - `seed(prisma: PrismaClient): Promise<SeedResult>` — в одной `$transaction`: TRUNCATE … RESTART IDENTITY CASCADE, затем вставка. При запуске файла напрямую (`tsx src/seed.ts`) создаёт клиент, вызывает `seed`, печатает результат, закрывает соединение.
  - `getOrderTotalMinor(prisma: PrismaClient, orderId: number): Promise<bigint>` — `$queryRaw` `SELECT COALESCE(SUM(quantity::bigint * unit_price_minor), 0) AS total FROM order_items WHERE order_id = ${orderId}`.

Данные (точные значения):

| | |
|---|---|
| Пользователи | Анна `anna@example.com`; Борис `boris@example.com` |
| Товары (начальные цены) | Клавиатура 499000; Мышь 199000; Монитор 2499000 |
| Заказ 1 — Анна, SHIPPED | клавиатура ×1 @499000, мышь ×2 @199000; история: `null→CREATED` 2026-12-01T10:00Z, `CREATED→CONFIRMED` 2026-12-01T12:00Z, `CONFIRMED→SHIPPED` 2026-12-02T09:00Z; `createdAt` 2026-12-01T10:00Z |
| Заказ 2 — Анна, CREATED | монитор ×1 @2499000; история: `null→CREATED` 2026-12-05T15:00Z |
| Заказ 3 — Борис, CONFIRMED | мышь ×1 @199000, монитор ×2 @2499000; история: `null→CREATED` 2026-12-03T11:00Z, `CREATED→CONFIRMED` 2026-12-03T14:00Z |
| После заказов | цена мыши → 249000 |

`unitPriceMinor` берётся из текущей `products.priceMinor` в момент создания позиции (не хардкодом), чтобы seed показывал механизм снимка цены.

- [ ] **Step 1: Написать падающие тесты** — `test/seed.test.ts`

Данные проверяются **целиком**, а не счётчиками: каждый тест читает строки из БД и сравнивает
`toEqual` с ожидаемым снимком (без `id`-зависимых случайностей — id детерминированы через RESTART IDENTITY).

```ts
it('seeds exactly the specified users')               // findMany orderBy id → [{id:1,email:'anna@example.com',name:'Анна'},{id:2,email:'boris@example.com',name:'Борис'}]
it('seeds exactly the specified products with current prices') // [{Клавиатура,499000},{Мышь,249000},{Монитор,2499000}]
it('seeds exactly the specified order items')         // все 5 строк (orderId, productId, quantity, unitPriceMinor) по таблице данных
it('seeds exactly the specified status history')      // все 6 строк (orderId, fromStatus, toStatus, changedAt) с точными датами
it('orders: owner, status, createdAt')                // o1 {userId:1,SHIPPED,2026-12-01T10:00Z}, o2 {1,CREATED,2026-12-05T15:00Z}, o3 {2,CONFIRMED,2026-12-03T11:00Z}
it('invariant: orders.status equals last history entry') // для каждого заказа: последняя по (changedAt, id) → toStatus === status; первая fromStatus === null; цепочка непрерывна (from[i] === to[i-1]); changedAt строго возрастает
it('price snapshot: price change does not affect old orders') // mouse.priceMinor 249000; позиции мыши в o1/o3 = 199000; totals o1 897000n, o2 2499000n, o3 5197000n
it('price snapshot: changing price again still keeps totals') // в тесте поднять цену монитора до 3000000 → totals не изменились
it('is idempotent')                                   // seed дважды → полный снимок всех 5 таблиц идентичен первому прогону
it('replaces pre-existing data')                      // перед seed вставить постороннего пользователя/заказ → после seed его нет, id начинаются с 1
it('is atomic: failure mid-seed leaves previous data intact') // см. ниже
```
`is atomic`: сбой создаётся в реальной БД, без моков — тест создаёт временный `BEFORE INSERT`
триггер на `order_status_history`, бросающий исключение (удаляется в `finally`). Перед вызовом в БД
есть посторонний пользователь. Ожидание: `seed` отклонён с текстом исключения триггера; посторонний
пользователь на месте, ни одной строки seed (товаров, заказов) нет.

`describe('getOrderTotalMinor')`
```ts
it('sums quantity × unit price')                      // 897000n для o1
it('returns 0n for an order without items')
it('does not overflow int4')                          // монитор ×1000 @2499000 → 2499000000n
it('returns 0n for a non-existent order id')
it('ignores current product price')                   // меняем products.price_minor → сумма прежняя
```

- [ ] **Step 2: Запустить — падают**

Run: `pnpm --filter @orders/database test -- seed`
Expected: FAIL — `seed` / `getOrderTotalMinor` не существуют.

- [ ] **Step 3: Реализовать `seed` и `getOrderTotalMinor`** по Interfaces и таблице данных.

- [ ] **Step 4: Тесты проходят**

Run: `pnpm --filter @orders/database test`
Expected: все тесты (schema + seed) passed.

- [ ] **Step 5: Seed на основной базе**

Run: `pnpm db:seed && docker compose exec postgres psql -U orders -d orders -c "select id, user_id, status from orders order by id"`
Expected: 3 строки: `1|1|SHIPPED`, `2|1|CREATED`, `3|2|CONFIRMED`.

---

### Task 3: Документация этапа и SQL-примеры

**Files:**
- Create: `packages/database/docs/stage-1-database.md`, `packages/database/docs/stage-1-queries.sql`, `packages/database/README.md`

**Interfaces:**
- Consumes: схема (Task 1), seed-данные и их суммы (Task 2).

- [ ] **Step 1: `stage-1-queries.sql`** — запросы с комментарием «ожидаемый результат на seed»:
  1. Все заказы пользователя `anna@example.com` с суммой (JOIN users, LEFT JOIN order_items, `SUM(quantity::bigint * unit_price_minor)`, `ORDER BY o.created_at DESC`) → заказы 2 (2499000) и 1 (897000).
  2. Позиции заказа 1 рядом с текущей ценой товара (`oi.unit_price_minor` vs `p.price_minor`) → мышь: 199000 vs 249000.
  3. История статусов заказа 1 по `changed_at, id` → 3 строки.
  4. Заказы в статусе `CONFIRMED` (по `orders.status`) → заказ 3.

- [ ] **Step 2: Проверить запросы на seed-данных**

Run: `docker compose exec -T postgres psql -U orders -d orders < packages/database/docs/stage-1-queries.sql`
Expected: результаты совпадают с комментариями в файле.

- [ ] **Step 3: `stage-1-database.md`** — Mermaid ER-диаграмма из §5 спеки; таблица связей (1:N, N:1, N:M через `order_items`); раздел «Цена на момент покупки»; статусы; ответы на 4 вопроса из §7 спеки, в каждом — ссылка на соответствующий запрос из `stage-1-queries.sql` и эквивалент на Prisma для вопроса 2 (`prisma.order.findMany({ where: { userId }, include: { items: true }, orderBy: { createdAt: 'desc' } })`).

- [ ] **Step 4: `README.md` пакета** — требования (Node 26 через nvm, pnpm 12, Docker); команды по порядку: `pnpm install`, `cp packages/database/.env.example packages/database/.env`, `pnpm db:up`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm test`, `pnpm db:down`; ссылки на docs.

- [ ] **Step 5: Прогон с нуля по README**

Run: `docker compose down -v && pnpm db:up && pnpm db:deploy && pnpm db:seed && pnpm test`
Expected: всё зелёное; seed печатает 3 заказа; БД пересоздана только командами из README.
