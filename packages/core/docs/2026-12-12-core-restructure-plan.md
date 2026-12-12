# Переход на структуру contracts + core (modules / platform / shared)

Дата: 2026-12-12. Ветка: `refactor/core-structure`.
Порядок в каждой задаче: `structure-keeper` (или вручную по `safe-refactor`) → `code-reviewer` в режиме «Refactor tasks» → коммит.
Это рефакторинг: поведение, сигнатуры экспортов, SQL и ассерты тестов не меняются. Исключения перечислены в задаче явно.

## Что решили и почему

| Решение | Почему |
|---|---|
| Было 3 апки + 6 пакетов → стало 3 апки + 2 пакета: `@orders/contracts` и `@orders/core` | 4.3k строк кода не оправдывают 6 наборов `package.json`/tsconfig/vitest; пакеты не публикуются и тестируются на одной БД |
| `contracts` остаётся отдельным пакетом | у него есть второй потребитель — фронтенд; зависит только от `zod` |
| `entities` — не отдельный пакет, а папка в модуле | один потребитель (`core`); фронт работает с DTO из контрактов, не с entities |
| Апки (`public-api`, `private-api`, `worker`) остаются как есть | это три деплоя; в них только wiring: entry, config, routes, auth-хуки |
| Микросервисы — нет | при текущем размере дают три БД, брокер и eventual consistency без выгоды |
| Внутри `core`: `modules/<module>/{services,repositories,entities,mappers,cache}` | понятно человеку из фронтенда; модуль = папка фичи |
| `platform/` — техника (db, cache, http, process, logger), `shared/` — общий код модулей (errors, pagination) | `platform` не знает бизнес-слов и не импортирует `modules` |
| Тесты рядом с кодом: `foo.ts` + `foo.test.ts`, хелперы в `src/testing/` | легче найти тест, видно, что не покрыто |
| Суффиксы ролей: `.service.ts`, `.repository.ts`, `.entity.ts`, `.mapper.ts`, `.cache.ts`, `.contracts.ts` | роль файла видна по имени |
| Сервис владеет транзакцией и передаёт `tx` в репозитории | запись заказа и outbox-событие остаются атомарными |
| Сервисы — функции `(deps, input)`; репозиторий — объект `<name>Repository` с методами `(tx, …)` | без классов и DI-контейнера |
| Обработка ошибок HTTP живёт в `platform/http/errors`, подключается в `createHttpApp` | одна точка для обеих API |

Правила записаны в `.claude/skills/code-structure`, `typescript-rules`, `project-conventions`, `safe-refactor`, `safe-execution`, `real-tests` и в агентах.

## Целевая структура

```
packages/contracts/src/{auth,catalog,orders,events,shared}/<name>.contracts.ts (+ .test.ts)
packages/core/
├── prisma/            schema.prisma, migrations/, seed.ts, schema tests
├── src/
│   ├── index.ts  http.ts  process.ts          entry points
│   ├── modules/{catalog,auth,orders,outbox}/
│   │   ├── index.ts  types.ts
│   │   └── services/  repositories/  entities/  mappers/  cache/
│   ├── platform/{db,cache,logger,http/{app,errors,request},process/{env,lifecycle}}
│   ├── shared/{errors,pagination}
│   └── testing/{db,redis,http}  global-setup.ts  index.ts  prepare.ts
apps/<app>/src/  server.ts|main.ts  app.ts  config.ts  types.ts  auth/  routes/  testing/
```

## Фаза 1 — слияние пакетов (готово)

- Скрипт `.superpowers/migration/migrate.mjs` по карте `map.mjs`: перенос файлов и пересчёт всех путей (`import`, `export … from`, `new URL(…, import.meta.url)`).
- Baseline до переноса: 81 тест-файл, 1903 теста, все зелёные; полный список имён тестов и экспортов каждого entry.
- После: 81 / 1903, все зелёные, `tsc` чистый в 5 пакетах. Экспорты `@orders/core` = объединение старых `database`, `logger`, `cache`, `business-logic`; `/http` = старый `http-kit`; `/process` = старый `http-kit/process`.
- Изменённые ассерты (публичный API старых пакетов, смысл сохранён): 8 тестов в `prisma/schema.test.ts`, `prisma/core-schema.test.ts`, `prisma/seed.test.ts`, `src/process.test.ts`. Переименовано 37 тестов (имена пакетов в названиях).

## Фаза 2 — модули: services / repositories / entities

Каждая задача — один модуль. После каждой: `tsc`, все тесты (число и имена равны предыдущему шагу), ревью, коммит.

Ревью фазы 1 (APPROVE после правок): нашло нарушения направлений импортов, которых не было в исходном плане, — они добавлены в задачи 2.0, 2.1, 2.3, 2.6.

### Задача 2.0 — страховочный тест «без Fastify» (новый тест, не рефакторинг)
- В `src/process.test.ts`: дочерний процесс с resolve-хуком, который бросает на `fastify`, импортирует `@orders/core` и `@orders/core/process` — оба должны загрузиться. Тот же приём, что в `prisma/core-schema.test.ts` для generated-клиента.
- Зачем: после слияния `fastify` стал зависимостью `core`, а воркер грузит `@orders/core`; статический скан папок это не ловит.

### Задача 2.1 — shared и типы
- `DomainErrorCode`, `NotFoundEntity` → `shared/errors/types.ts`. После этого `platform/http/errors` не импортирует `modules/`.
- `Page<T>`, `CursorPosition`, `PageDto` → `shared/pagination/types.ts`. После этого `shared/pagination/page-dto.ts` не импортирует `platform/`.
- `Deps`, `Tx` → `platform/db/types.ts`.

### Задача 2.2 — outbox
- `repositories/append-outbox-event.ts` → `repositories/outbox.repository.ts` (`outboxRepository.append(tx, type, payload)`).
- `EventPayload` → `modules/outbox/types.ts`. `modules/outbox/index.ts` — публичный API модуля.
- Экспорт `appendOutboxEvent` из `@orders/core` сохраняется (воркер и тесты его используют).

### Задача 2.3 — catalog
- `services/{create,get,list,update-product-price}.ts` → `services/catalog.service.ts`.
- Запросы Prisma и `SELECT … FOR NO KEY UPDATE` → `repositories/product.repository.ts`.
- `Product` → `entities/product.entity.ts`; инпуты → `modules/catalog/types.ts`.
- `platform/cache/{invalidate,read-through}.ts` импортируют `CATALOG_GENERATION_KEY` из `modules/catalog/cache/catalog-keys.ts` (platform → modules). Ключ поколения передаётся параметром из `catalog.cache.ts`; `platform/cache` знает только «есть ключ поколения», без слова catalog.
- `catalog-keys.ts` → `cache/catalog-keys.cache.ts` (суффикс роли).
- **Отступление (принято при выполнении):** вместо параметра `read-through.ts` и `invalidate.ts` перенесены в `modules/catalog/cache/*.cache.ts` вместе с типами `ReadThroughSpec`, `Decoded`, `Snapshot`, `PendingWrite` (→ `modules/catalog/types.ts`). Причина: оба используются только каталогом, а параметр поменял бы публичные сигнатуры `readThrough`/`invalidate` из `@orders/core`. В `platform/cache` остались клиент Redis, URL, `CacheDeps`/`CacheLog` и `LoggableError`.

### Задача 2.4 — auth
- `register-user`, `verify-credentials` → `services/auth.service.ts`; `password.ts` остаётся рядом.
- `issue`/`rotate`/`revoke-refresh-token` → `services/refresh-token.service.ts`.
- `repositories/refresh-token-store.ts` → `repositories/refresh-token.repository.ts`; запросы пользователей → `repositories/user.repository.ts`.
- `User` → `entities/user.entity.ts`.
- `prisma/seed.ts` хеширует пароли через `modules/auth/services/password.ts` (убрать вторую настройку argon2). Это изменение поведения сида только если параметры различаются — сначала сверить, при расхождении остановиться и спросить.

### Задача 2.5 — orders
- `services/create/*` → `services/order.service.ts` (create + replay + merge items); при >200 строк — `services/create/`.
- `services/read/*` → в `order.service.ts` (get, getById, list).
- `services/status/*`, `services/history/*` → `services/order-status.service.ts`.
- `repositories/{insert-order,order-reader,order-total,order-row-mapper,status-history-reader}.ts` → `repositories/order.repository.ts`, `repositories/order-status.repository.ts`.
- `entities/{status-transitions,order-request-hash}.ts` → `entities/order-status.entity.ts`, `entities/order.entity.ts`; `Order`, `OrderItem`, `StatusHistoryEntry` туда же.
- `modules/types.ts` удаляется (всё разнесено по модулям).

### Задача 2.6 — проверка границ
- **Решение пользователя:** без dependency-cruiser (с typescript 7.0 он не работает). Границы держат ревью и аудит `structure-keeper`.
- Добавить `dependency-cruiser` (версию проверить `npm view`) и скрипт `pnpm lint:deps` с правилами из `code-structure` → «Import directions». Нужна новая зависимость — согласовать перед установкой.
- Тест «the testing entry exports exactly the documented runtime API» (`prisma/core-schema.test.ts`) теперь проверяет `testing/db/index.ts` — переименовать в «the db testing barrel …» или направить на публичный entry.
- Удалить раздел «Migration status» из `code-structure`, если аудит `structure-keeper` чистый.

### Задача 2.7 — закрытие аудита structure-keeper
Аудит после 2.5 вернул NOT CLEAN. Что сделано:
- **A1.** `orders/mappers/order-row.mapper.ts` перенесён в новый `repositories/order-read.repository.ts` (`orderReadRepository`: findById, findByIdForUser, getExisting, findPage), где разбор строк стал приватным. В `order.repository.ts` остались запись и короткие выборки. `shared/errors/db-errors.ts` переехал в `platform/db/db-errors.ts` (shared больше не трогает Prisma). Добавлен `SqlFragment` в `platform/db/types.ts`, так что `orders/types.ts` не импортирует Prisma. `getTotalMinor(db: Tx)`. catalog наружу отдаёт только `findProductPrices`. Добавлен тип `OrderStatusChange`, `CurrentOrderStatus` перенесён в `orders/types.ts`, seed импортирует `computeOrderRequestHash` из `orders/index.ts`. У `findByIdempotencyKey` результат стал `readonly` (меняется только тип).
- **A2.** Типы переложены по местам. Конфиг процесса, env-shape и shutdown перенесены из `platform/http/types.ts` в `platform/process/types.ts`. Типы тестовых хелперов (`LogLine`, `LogSink`, `ServiceExit`, `ServiceProcess`, `ServiceProcessOptions`) и `DbErrorInfo` из `prisma/types.ts` перенесены в `src/testing/types.ts`. `EventType` из `contracts/src/types.ts` переехал к `EVENT_TYPES` в `events/event.contracts.ts`, а `contracts/src/types.ts` удалён. В seed тип `Transaction` заменён на `Tx`. `computeOrderRequestHash` принимает `OrderItemRequest[]`.
- **A3 (тесты).** Смешанные импорты вида `import { a, type B }` разделены на отдельный `import type` (12 файлов). Блоки истории статусов перенесены в `order-status.service.history.test.ts` (имена тестов прежние). `contracts-seam.test.ts` и `db-clock.test.ts` переехали в `prisma/`, первый теперь импортирует `@orders/contracts`. Тест конверта outbox переименован в `outbox.repository.envelope.test.ts`. Экспортируемые типы тестовых хелперов собраны в `src/testing/types.ts` (в contracts — `IssueSummary`), дубль `ItemRow` убран, а локальные типы тестов схемы с другой формой получили префикс (`SchemaProductRow`, `SchemaHistoryRow`, `SchemaUserRow`, `SchemaTokenRow`). Тест outbox использует `Tx`. Статическая проверка «нет Fastify в /process» теперь смотрит и `platform/process/types.ts` (+1 тест, всего 958).
- **A4 (повторный аудит).** `outbox.repository.envelope.test.ts` → `prisma/outbox-envelope.test.ts` (тест стыка outbox ↔ контракты, вызывает сервисы трёх модулей). `testing/http/testing-helpers.test.ts` → `http.test.ts`. `GateEnding`, `ColumnRow` (был в двух тестах) и `OrderKeys` перенесены в `testing/types.ts`. `GateRollback` вынесен в `testing/gate-rollback.ts`. `newOrderKeys` вынесен в `order-helpers.ts`; у Vitest каждый файл изолирован, поэтому счётчик ведёт себя как прежние две копии. В `auth/types.ts` добавлен `NewUser`. У `refreshTokenRepository.insert` клиент назван `db`. `FixtureOrder.items` использует `OrderItem[]`.
- **Нестабильный тест (не исправлен, вне рефакторинга):** `changeOrderStatus: concurrency …` иногда падает на «Timed out waiting for 2 backends blocked on a lock» (`waitForLockWaiters`, 10 с). Падал один раз на шаге 2.2 и один раз на A4, оба раза под параллельной нагрузкой; повторы зелёные. Чинить отдельной задачей.
- **Отступление от 2.5, принято:** `order-request-hash.entity.ts` остаётся отдельным файлом (у него свой тест и его использует seed). `orderRepository.userExists` читает `users` внутри orders, потому что связи orders → auth нет.

## Задача 2.8: каждый юнит в своей папке (решение пользователя 2026-12-12)
- Правило: юнит — это папка с именем без суффикса роли, внутри `index.ts` и `index.test.ts`. Если тестов много, дополнительные файлы лежат в `<unit>/tests/<flow>.test.ts`. Тесты стыков между модулями лежат в `src/seams/<name>/index.test.ts`.
- Применено к contracts, core и трём приложениям. Скрипт `.superpowers/migration/folder-map.py` строит карту переносов old → new, `move-files.mjs` переносит файлы и правит пути в импортах и в `new URL(…, import.meta.url)`.
- Плоскими файлами остались только entries, `types.ts` и закреплённые файлы `testing/`.
- Тесты `prisma/{outbox-envelope,db-clock,contracts-seam}` перенесены в `src/seams/`. `env.test.ts` разделён: блок `parseEnv error format` теперь в `parse-env/index.test.ts`, остальное — в `env-schemas/index.test.ts`.
- В apps тесты роутов разложены по роутам: `routes/orders/tests/{create,read,change-status}.test.ts`; тест private-api `catalog-cache-seam` перенесён в `seams/catalog-cache/`.
- Проверка:
  - имена всех тестов до и после совпадают во всех пяти пакетах: contracts 297, core 958, public-api 299, private-api 190, worker 163; `tsc` чистый;
  - единственная правка внутри теста — ожидаемое имя файла в stack trace (`describe-failure/index.test.ts`).
- Обновлены скиллы `code-structure`, `real-tests`, `safe-refactor`, `typescript-rules` и агенты `test-writer`, `structure-keeper`.
- По ревью:
  - тесты, которые проверяли чужой юнит, разнесены по своим юнитам: `DOMAIN_ERROR_STATUS` → `domain-error-status/`, `UnauthorizedError class` → `unauthorized-error/`, `GET /health` → `health/`, тест `ConfigError` → `config-error/` (новое имя: `ConfigError is an Error carrying the given message`);
  - сводный `testing/http/index.test.ts` разделён на `log-sink/`, `problem/`, `free-port/`, `service-process/`;
  - приведены к новым правилам `project-conventions`, агенты `code-reviewer`, `code-writer`, `structure-keeper` и устаревшие комментарии.
- Открыто: helpers `parseBase`, `configErrorMessage` и др. скопированы в `env-schemas/` и `parse-env/`; нужно вынести их в `src/testing/`.

## Открытые вопросы
- `INT4_MAX` объявлен в шести местах (contracts и core). Это дублирование кода, а не вопрос структуры.
- `ALLOWED_TRANSITIONS`: в entity (сейчас) или в контракты, если фронту нужны допустимые переходы статуса.
- `/dev:review` (глобальный скилл): правило 31 советует Joi/Yup, правило 6 может считать репозитории преждевременной абстракцией — поправить у себя.
- `statement_timeout` для Postgres — проверить; без него `/dev:review` правило 25 будет давать блокеры на каждый репозиторий.
