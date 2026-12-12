# Исправление проблем, найденных при документировании: план

Источники: разделы «Open points» в `apps/*/docs/how-it-works.md` и открытые пункты плана рефакторинга. Решение пользователя: «все чини» (2026-12-12).

Каждая задача идёт по циклу: test-writer (сначала падающие тесты) → code-writer → code-reviewer → исправления → коммит. Задачи выполняются по одной, потому что многие меняют одни и те же файлы. Миграции пишутся руками (SQL), без `prisma migrate dev`: он работает с dev-БД. Применяются через `migrate deploy` только к `orders_test`. После всех задач обновляются `how-it-works.md` и обзор системы.

## Задачи

План прошёл ревью (CHANGES REQUIRED). Правки ниже уже внесены.

| # | Проблема | Решение |
|---|---|---|
| F16 | `INT4_MAX` объявлен в нескольких местах | Экспорт `INT4_MAX` из `@orders/contracts` (`shared/limits`). Продакшн-код core (`request-schemas`, `cursor`, `orders/repositories/order`, где `INT4_MIN = -INT4_MAX - 1`) и public-api `access-token` импортируют его. `MAX_INT4` убран из `@orders/core/http` (ломающее изменение публичного API core, потребитель один: public-api). Литералы в тестах и тестовых хелперах остаются: это независимый оракул. |
| F17 | Хелперы env-тестов скопированы | `packages/core/src/testing/env/<unit>/` с barrel, экспорт через `@orders/core/testing`. Переносятся дубли из `env-schemas`/`parse-env` и `configErrorMessage`/`readEnvExample` из трёх `apps/*/config/index.test.ts`. |
| F15 | Нестабильный lock-wait тест | Сразу после чистки, чтобы не мешал остальным задачам. Сначала проверить гипотезу: ожидание в пуле pg не видно в `wait_event_type='Lock'`. Исключить `pg_backend_pid()`. Таймаут поднимать только если причина действительно в нагрузке. |
| F8 | `prisma.$disconnect()` пропускается, если бросил Redis | Два шага `disconnectCache` и `disconnectDatabase`, каждый через `runStep`: каждый сбой логируется отдельно, любой даёт exit 1. Меняются `ShutdownDeps`, `disconnectSafely` (используется в `listenOrExit`) и тесты `shutdown-deps`. |
| F14 | Worker: таймаут остановки 10 с при батче до 30 с | `processEnvShape(defaultShutdownTimeoutMs)`, в worker 35000. `apps/worker/.env.example`. README: grace period контейнера не меньше 35 с. |
| F3 | Комментарий `authenticate` неверен | Исправить: `www-authenticate` есть только у 401 `UNAUTHORIZED` от Bearer-проверки. |
| F4 | public-api: 415/400/413 приходят раньше 401 | Scope `/orders*` с `onRequest`-хуком: `addHook`, потом `await scope.register(orderRoutes)`. `userId` передаётся типизированно, без `as` и `!`: через `request.getDecorator`/`setDecorator`, если API есть в установленном Fastify, иначе через `WeakMap`-accessor. Тип в `apps/public-api/src/types.ts`. Сделано через `WeakMap`-accessor (`auth/request-user`), а не через `request.getDecorator<T>` Fastify: этот generic возвращает непроверенный `T` (скрытый cast); `WeakMap` не требует именованного типа, поэтому `types.ts` не изменился. Тесты: 401 раньше 415/400/413 без токена, HEAD, инвариант «все `/orders*` требуют токен» (как `private-api/app.test.ts`). |
| F5 | Удалённый пользователь читает заказы до истечения токена | Хук: сначала JWT (плохой токен → 401 без запроса в БД), потом `userExists(deps, userId)`, новый сервис в `modules/auth`, экспорт из `@orders/core`. `createOrderForExistingUser` остаётся (гонка между хуком и insert). Цена: одно чтение по PK на запрос; при недоступном Postgres запрос с валидным токеном получает 500. |
| F6 | Длина пароля до NFC | `.normalize('NFC')` перед `.min`/`.max` в `RegisterRequest` **и** `LoginRequest`. |
| F1 | Количество после слияния не проверяется | Лимит `MAX_ORDER_QUANTITY = 10000` экспортируется из контрактов. Refinement `CreateOrderRequest`: сумма по `productId` ≤ лимита, path `["items"]`, граница 10000/10001. Новая миграция `order_items_quantity_max_check CHECK (quantity <= 10000)`; старый `order_items_quantity_check` не трогаем. Seam-тест «лимит контракта ↔ CHECK». Переписать тесты с большими quantity (`prisma/schema.test.ts`, `seed.test.ts`, `order/tests/read.test.ts`). Overflow-guard `MAX_SAFE_INTEGER` проверяется на многих строках с ценой `INT4_MAX` и quantity 10000. Перед деплоем на dev: `SELECT max(quantity) FROM order_items`. |
| F2 | Регистрация в две записи | `registerUserWithSession` в `auth/services/auth`: хеш пароля вне транзакции, user и refresh-токен в одной `tx`, P2002 → `EmailTakenError`. `registerUser` остаётся (seed, тесты). Нюанс «FK → INVALID_CREDENTIALS» у register исчезает, обновить документацию. |
| F9 | private-api: 401 без `WWW-Authenticate` | Challenge `ApiKey header="x-api-key"`. Тест в `require-api-key` поменять. |
| F7 | Нет readiness | `GET /ready`. Ping-функции в `platform/db` и `platform/cache`, каждая с собственным таймаутом (иначе зависнет на недоступном хосте), передаются в `createHttpApp` через `HttpAppOptions`. Форма ответа в `@orders/contracts`. Postgres обязателен (503), Redis только сообщает статус. В private-api `/ready` вне guard; инвариант в `app.test.ts` учитывает это. У worker `/ready` нет: в нём нет HTTP. |
| F10 | `POST /products` без страховки | `createProduct` в транзакции + `outbox.append('product.created', { productId })`. Контракты: `EVENT_TYPES`, payload, envelope. Миграция: DROP/ADD `outbox_events_type_check` на 4 типа. Новый `invalidateProductListOrThrow`, handler в worker (`satisfies Handlers`). Обновить `core-schema.test.ts`, тесты catalog и product routes. Порядок деплоя: миграция → worker → private-api. Seed событий не пишет, это нормально. |
| F11 | 5 с без Redis — и событие мёртвое | Колонка `next_attempt_at`: миграция `ADD COLUMN ... NOT NULL DEFAULT now()`, затем `SET DEFAULT clock_timestamp()`; в `schema.prisma` `dbgenerated`. `markFailed`: `clock_timestamp() + least(2 * power(2, attempts-1), 600) * interval '1 second'` (сначала потолок, чтобы не было переполнения при attempts до 100). Claim: `next_attempt_at <= clock_timestamp()`. `MAX_ATTEMPTS` по умолчанию 10: паузы 2+4+…+512 с ≈ 17 мин. Тестовый хелпер сдвигает `next_attempt_at` назад; границы: attempts 1, потолок, 100. README replay SQL дополнительно ставит `next_attempt_at = now()`. `.env.example`. Деплой: сначала миграция, потом worker и API (новый код с `RETURNING next_attempt_at` до миграции падает с P2022). |
| F12 | Сбой батча без паузы | Пауза `max(poll, min(poll × 2^n, 30 с))`; `n` перестаёт расти на потолке и сбрасывается после успеха. Тест с poll 60000. |
| F13 | Outbox не чистится | В той же миграции, что F11: индекс `(processed_at) WHERE processed_at IS NOT NULL`. DELETE пачками по 1000 с `FOR UPDATE SKIP LOCKED` в подзапросе. `OUTBOX_RETENTION_HOURS` (1..8760, по умолчанию 168) и `OUTBOX_CLEANUP_INTERVAL_MS` (60000..86400000, по умолчанию 3600000), первый запуск через один интервал. `loop.stop()` прерывает и дожидается очистки, сигнал проверяется между пачками. Обновить config-тесты, `.env.example`, README. Мёртвые события не удаляются. |
| F19 | Хардкод: одно и то же число объявлено в нескольких местах (замечание пользователя) | Одно имя — один источник. Лимиты API (`DEFAULT_PAGE_LIMIT`, `MAX_PAGE_LIMIT`, `MAX_CURSOR_LENGTH`, `MAX_ITEM_QUANTITY`, диапазон статусов problem 400..599) живут в `@orders/contracts`; core (`request-schemas`, `classify-error`, `openapi/problem-responses`, `error-handler`) импортирует их. `EXIT_FAILURE`/`EXIT_SUCCESS` — один модуль в `platform/process`. Версия события — одна константа в контрактах (`EVENT_VERSION`), её используют outbox и worker. Тесты импортируют источник: `INT4_MAX` и прочие копии в тестах и тестовых хелперах удаляются; литерал закрепляется один раз, в тесте своего модуля. Уровни pino и общие таймауты тестов — в `src/testing`. После правки: скрипт-проверка, что ни одно значимое число не объявлено дважды. |
| F18 | Документация | `how-it-works.md` ×3, обзор системы, README worker. Опубликованную страницу пересобрать. |

**Миграции.** Пишутся руками, папки с именами вручную, `schema.prisma` в том же коммите. В `orders_test` попадают только через global setup тестов (`testing/db/prepare`, `DATABASE_URL=TEST_DATABASE_URL`). `pnpm db:deploy`/`db:migrate` агенты не запускают: `prisma.config.ts` берёт dev-БД из `.env`. Если миграция упала на `orders_test`, восстановление требует `migrate resolve` или `db:reset:test`: это делает пользователь. После мержа пользователь запускает `pnpm db:deploy` на dev; без этого claim в worker и `POST /products` упадут.

**Связь с OpenAPI.** Этот план выполняется до O2: F4, F7, F9 и F10 меняют то, что O3/O4 будут документировать.

## Сознательно не меняем

Ниже описаны решения по безопасности и дизайну, а не дефекты. Каждое записано в документации.

- **Повтор refresh-токена разлогинивает.** Окно «прощения» ослабило бы защиту от кражи токена.
- **Нет строгого порядка событий в outbox.** Обработчики идемпотентны и не зависят от порядка.
- **В private-api нет `GET /products`.** Чтение каталога живёт в public-api. Добавить его — новая функциональность, а не исправление.
- **Снижение `MAX_ATTEMPTS` молча хоронит события.** Это поведение описано в README.

## Не в этом плане (остаются открытыми)
`statement_timeout` на соединениях (F7 ставит таймаут только на ping), `lint:deps` (dependency-cruiser, новая зависимость — нужно согласие), переименование теста testing-entry, раздел «Migration status» в `code-structure`, место `ALLOWED_TRANSITIONS`. Тестами не закреплены: `GET /products` в private-api → 404 и сдвиг `updated_at` при смене статуса; их добавляем в F18.

## Порядок
F16, F17 → F15 → F8, F14 → F3, F4, F5, F6, F1, F2 → F19 (сразу после F1) → F9, F7 → F10, F11+F13 (одна миграция), F12 → F18.
