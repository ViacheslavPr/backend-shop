# Orders Lab — подпроект 1: ядро (contracts, logger, business-logic, outbox)

Дата: 2026-12-09
Статус: черновик на согласование (обновлён: JWT)

## 1. Зачем

Приложение Orders Lab строится из трёх сервисов (`public-api`, `private-api`, `worker`) поверх общих пакетов.
Этот подпроект создаёт ядро, на которое опираются все сервисы: контракты данных, логгер и бизнес-сценарии
(оформление заказа, смена статуса, каталог). HTTP, кеш и воркер — следующие подпроекты.

Порядок подпроектов (согласован с пользователем): **1. ядро** → 2. public-api → 3. private-api + cache → 4. worker.

Роли сервисов (согласованы, предложены Claude):
- **public-api** — покупатель: регистрация и вход (JWT), каталог, оформление заказа (`Idempotency-Key`),
  мои заказы, история статусов. `userId` берётся только из проверенного JWT (решение пользователя).
- **private-api** — бэк-офис под `x-api-key`: товары и цены, смена статуса по правилам, заказы по статусу.
- **worker** — обработка событий `order.created`, `order.status_changed`, `product.price_changed`:
  инвалидация кеша, уведомления (лог).

## 2. Цели, не-цели, анти-цели

**Цели**
- `packages/contracts` — Zod-схемы DTO запросов/ответов и событий; TS-типы выводятся из схем.
- `packages/logger` — фабрика Pino-логгера.
- `packages/business-logic` — сценарии из §6, работающие поверх `@orders/database`, без HTTP.
- `packages/database` — миграция: таблица `outbox_events`, поля идемпотентности в `orders`.
- Реальные тесты против PostgreSQL, включая конкурентные сценарии.

**Не-цели**
- HTTP-сервера, маппинг ошибок в problem+json (подпроекты 2–3).
- Redis/кеш (подпроект 3), обработка outbox (подпроект 4).
- HTTP-часть аутентификации (выдача/проверка JWT, `Authorization: Bearer`) — подпроект 2 (public-api).
- Сброс пароля, подтверждение email, роли, «выйти на всех устройствах» (если понадобится — отдельно).
- Оплата, склад/остатки, отмена заказа, мультивалютность.

**Анти-цели (провал, даже если «работает»)**
- Заказ записан, а событие в outbox — нет (или наоборот).
- Повторный `createOrder` с тем же `Idempotency-Key` создаёт второй заказ.
- Два параллельных `changeOrderStatus` оба «успешны» и оставляют историю противоречивой.
- Статус можно перевести назад или через шаг (`CREATED → SHIPPED`).
- Пользователь видит чужой заказ (или узнаёт о его существовании).
- `business-logic` импортирует Fastify/HTTP или создаёт подключение к БД сам.

## 3. Ограничения

- Проектные правила: скиллы `project-conventions`, `clean-code`, `typescript-rules`, `real-tests`;
  агенты `test-writer` → `code-writer` → `code-reviewer`.
- Последние стабильные версии: zod 4.6.x, pino 10.4.x (на 2026-12-09); проверять `npm view` перед установкой.
- Всё своё — внутри пакета (docs, tests, README, `.env.example` если нужен).
- Тесты — против `orders_test`, через тот же guard, что в `@orders/database`.
- Коммиты — только по команде пользователя. Код — только по команде пользователя.

## 4. Подходы к доставке событий

| | Подход | Итог |
|---|---|---|
| **A** | Transactional outbox: событие пишется в `outbox_events` в той же транзакции; worker опрашивает с `FOR UPDATE SKIP LOCKED` | **Выбран пользователем** |
| B | Публикация в Redis Streams после коммита | Отклонён: событие теряется при падении между коммитом и публикацией |
| C | Outbox + relay в Redis Streams | Отклонён: лишнее звено для учебного проекта |

## 5. Изменения в `packages/database` (миграция №2)

### outbox_events
| Поле | Тип | Ограничения |
|---|---|---|
| id | uuid | PK, default `gen_random_uuid()` — id события для идемпотентности потребителя |
| type | text | NOT NULL, CHECK in (`order.created`, `order.status_changed`, `product.price_changed`) |
| version | integer | NOT NULL, default 1, CHECK ≥ 1 — версия схемы payload |
| payload | jsonb | NOT NULL — только внутренний payload; конверт `{id, type, version, occurredAt, payload}` собирается из колонок |
| occurred_at | timestamptz | NOT NULL, default clock_timestamp() (DB clock at insert, µs; migration #3) |
| processed_at | timestamptz | NULL до обработки |
| attempts | integer | NOT NULL, default 0, CHECK ≥ 0 |
| last_error | text | NULL |

Индекс: частичный `(occurred_at, id) WHERE processed_at IS NULL` — выборка необработанных.
Поля `processed_at/attempts/last_error` использует только worker (подпроект 4); здесь — только запись.

### users: пароль (аутентификация JWT — решение пользователя)
- `password_hash text NOT NULL` — argon2id (библиотека `@node-rs/argon2`, последняя стабильная).
- Email при регистрации и входе нормализуется: trim + lowercase (в contracts); UNIQUE по `email` остаётся.
- Seed получает детерминированные dev-пароли (например, `anna-dev-password`), записанные в README как dev-only.

### refresh_tokens (решение пользователя: refresh-токены)
| Поле | Тип | Ограничения |
|---|---|---|
| id | uuid | PK, default `gen_random_uuid()` |
| user_id | integer | NOT NULL, FK → users.id, ON DELETE CASCADE |
| family_id | uuid | NOT NULL — цепочка ротаций одного входа |
| token_hash | text | NOT NULL, UNIQUE — SHA-256 от токена; сам токен в БД не хранится |
| expires_at | timestamptz | NOT NULL |
| created_at | timestamptz | NOT NULL, default clock_timestamp() (DB clock at insert, µs; migration #3) |
| revoked_at | timestamptz | NULL — отозван (ротация, выход, обнаружено повторное использование) |
| replaced_by_id | uuid | NULL, FK → refresh_tokens.id — следующий токен в цепочке |

Индексы: `(user_id)`, `(family_id)`.

### orders: идемпотентность
- `idempotency_key text NOT NULL`, `request_hash text NOT NULL`;
- UNIQUE `(user_id, idempotency_key)`.

Ключ **обязателен** для каждого заказа — один путь кода, без «заказов без защиты от дублей».
Seed получает детерминированные ключи (`seed-order-1..3`) и хеши; тесты и docs `@orders/database`
обновляются под новую схему.

### Тестовая инфраструктура
`@orders/database` получает второй экспорт `@orders/database/testing`: guard тестовой БД,
`truncateAll()`, `prepareTestDatabase()` (generate + `migrate deploy` на `TEST_DATABASE_URL`).
Тесты `business-logic` используют его в своём global-setup — без копирования (DRY);
минграция №2 применяется к `orders_test` этим же шагом.

## 6. business-logic: сценарии

Все сценарии — функции `(deps, input) => Promise<result>`, `deps = { prisma: PrismaClient }`.
Вход уже провалидирован контрактами на границе (в apps); сценарии проверяют только бизнес-правила.

Сценарии возвращают **доменные типы** business-logic (`Date` для времени, `number` для денег после
проверки safe integer), а не DTO: преобразование в DTO (ISO-строки) — в apps. От `@orders/contracts`
business-logic зависит только ради схем событий: payload проверяется схемой **до** записи в outbox.

| Сценарий | Правила |
|---|---|
| `registerUser(deps, { email, name, password })` | email занят → `EmailTakenError`; пароль хешируется argon2id; возвращает пользователя без хеша |
| `verifyCredentials(deps, { email, password })` | успех → `{ userId }`; неизвестный email и неверный пароль → **одна и та же** `InvalidCredentialsError`; для неизвестного email всё равно выполняется проверка против фиктивного хеша (одинаковое время ответа) |
| `issueRefreshToken(deps, { userId, now })` | новый `family_id`; токен — 32 случайных байта (base64url), в БД — только SHA-256; TTL 30 дней; возвращает сырой токен и `expiresAt` |
| `rotateRefreshToken(deps, { refreshToken, now })` | см. «Refresh-токены» ниже |
| `revokeRefreshToken(deps, { refreshToken, now })` | выход: отзывает всю семью токена; неизвестный/уже отозванный токен — успех без изменений (идемпотентно, не раскрывает состояние) |
| `listProducts(deps)` | все товары, сортировка по id |
| `getProduct(deps, { productId })` | нет → `NotFoundError('product')` |
| `createProduct(deps, { name, priceMinor })` | — |
| `updateProductPrice(deps, { productId, priceMinor })` | нет → NotFound; в одной транзакции: update + outbox `product.price_changed` {productId, oldPriceMinor, newPriceMinor}; цена не изменилась → без события |
| `createOrder(deps, { userId, idempotencyKey, items })` | см. ниже |
| `getOrder(deps, { userId, orderId })` | чужой или несуществующий → `NotFoundError('order')` (не раскрываем существование); ответ: заказ, позиции, `totalMinor`, статус |
| `listUserOrders(deps, { userId, limit, cursor? })` | keyset-пагинация по `(created_at DESC, id DESC)`, `nextCursor` |
| `getOrderStatusHistory(deps, { userId, orderId })` | правило владения как в getOrder; сортировка `(changed_at, id)` |
| `changeOrderStatus(deps, { orderId, toStatus })` | см. ниже |
| `listOrdersByStatus(deps, { status, limit, cursor? })` | для private-api, та же пагинация |

### createOrder
1. Позиции с одинаковым `productId` объединяются суммой `quantity` (PK `(order_id, product_id)` не допускает дублей).
2. `request_hash` = SHA-256 канонизированного запроса (позиции после объединения, отсортированы по productId).
3. Транзакция: пользователь существует (иначе `NotFoundError('user')`); все товары существуют
   (иначе `UnknownProductsError` со списком id); `unit_price_minor` = текущая `products.price_minor`;
   вставка заказа (CREATED, ключ, хеш), позиций, истории `null → CREATED`, outbox `order.created`
   {orderId, userId, totalMinor, items}.
4. Идемпотентность: уже есть заказ с `(userId, key)`: тот же хеш → вернуть существующий заказ с флагом
   `replayed: true`; другой хеш → `IdempotencyConflictError`. Гонка двух одновременных запросов с одним
   ключом разрешается UNIQUE-ограничением: проигравший перечитывает и действует по тому же правилу.

### Refresh-токены
- Ротация при каждом обновлении: старый токен отзывается (`revoked_at`, `replaced_by_id`), выдаётся новый в той же семье
  с **тем же** `expires_at` — срок семьи не продлевается дальше 30 дней от входа (абсолютный срок). Сырой новый токен
  возвращается вызывающему.
- Условный `UPDATE ... WHERE id = :id AND revoked_at IS NULL` в транзакции: из двух одновременных обновлений
  одним токеном выигрывает ровно одно.
- **Обнаружение повторного использования:** предъявлен токен, который уже отозван ротацией → отзывается вся семья,
  ошибка `REFRESH_TOKEN_REUSED`. Следствие (осознанно): проигравший в гонке двух одновременных обновлений
  тоже вызывает отзыв семьи — пользователь войдёт заново. Безопасность важнее удобства.
- Неизвестный, истёкший токен или токен, отозванный выходом → `INVALID_REFRESH_TOKEN`.
- Время (`now`) передаётся параметром — тесты проверяют истечение без ожидания и без моков.

### changeOrderStatus
- Разрешённые переходы: `CREATED → CONFIRMED`, `CONFIRMED → SHIPPED`. Таблица переходов — данные (lookup), не `if`.
- Транзакция: условный `UPDATE orders SET status = :to WHERE id = :id AND status = :from`;
  0 строк → перечитать: заказа нет → NotFound; статус уже другой → `ConcurrentModificationError`.
  Затем история `from → to` и outbox `order.status_changed` {orderId, userId, fromStatus, toStatus}.
- Недопустимый переход → `InvalidStatusTransitionError {from, to}`; ничего не пишется.

### Ошибки
Классы-наследники `DomainError` с полем `code` (стабильная строка для маппинга в HTTP):
`NOT_FOUND`, `UNKNOWN_PRODUCTS`, `IDEMPOTENCY_CONFLICT`, `INVALID_STATUS_TRANSITION`, `CONCURRENT_MODIFICATION`,
`EMAIL_TAKEN`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_REUSED`,
`INVALID_CURSOR` (курсор не декодируется или указывает на некорректные значения; в HTTP → 400).

### Деньги в ответах
`totalMinor` считается в SQL как `bigint` (как `getOrderTotalMinor`), в DTO — `number` в копейках
после проверки `Number.isSafeInteger` (иначе ошибка, не тихая потеря точности).

## 7. contracts

Zod 4. Экспорт: схемы и `z.infer`-типы. Без зависимостей кроме zod.
- Товары: `ProductDto`, `CreateProductRequest` (name 1..200, priceMinor int 0..2147483647),
  `UpdateProductPriceRequest`.
- Заказы: `CreateOrderRequest` (items 1..50; productId положительный int4; quantity int 1..10000),
  `OrderDto` (id, userId, status, createdAt ISO-строка, items[{productId, quantity, unitPriceMinor}], totalMinor),
  `OrderStatusHistoryEntryDto`, `ChangeOrderStatusRequest` (toStatus enum), `PageQuery` (limit 1..100, default 20; cursor opaque string),
  `Page<T>` {items, nextCursor|null}.
- Аутентификация: `RegisterRequest` (email RFC-валидный, нормализованный; name 1..200; password 12..128 символов),
  `LoginRequest`, `RefreshRequest` {refreshToken}, `LogoutRequest` {refreshToken},
  `TokenResponse` {accessToken, tokenType: 'Bearer', expiresIn, refreshToken, refreshExpiresAt}.
- Заголовки: `IdempotencyKey` (1..200 печатных ASCII).
- Ошибки: `ProblemDetails` (RFC 9457: type, title, status, detail, instance, code).
- События: конверт `{ id: uuid, type, version: 1, occurredAt, payload }` и схемы payload трёх типов.
- Статусы: `OrderStatus` enum `CREATED|CONFIRMED|SHIPPED` — один источник, сверяется тестом с enum БД.

## 8. logger

`createLogger({ service, level?, destination? }): Logger` (pino):
- JSON в stdout; `base: { service }`; ISO-время;
- `level` из аргумента или `LOG_LEVEL`, по умолчанию `info`; неизвестный уровень → ошибка при старте;
- `redact`: `req.headers.authorization`, `req.headers["x-api-key"]`, `*.password`, `*.token`;
- `destination` — для тестов (реальный поток, без моков pino);
- pino-pretty — только devDependency сервисов, не этого пакета.

## 9. Проверка (реальные тесты)

- Миграция №2: структура `outbox_events` и новых полей через `pg_catalog`; CHECK и UNIQUE с границами.
- createOrder: полный снимок (заказ, позиции, история, outbox) после успеха; цены = текущие;
  объединение дублей; неизвестные товары/пользователь → ошибка и **ничего не записано**;
  повтор с тем же ключом → тот же заказ, `replayed`, новых строк нет; другой payload → конфликт;
  **конкурентно** два запроса с одним ключом → ровно один заказ.
- changeOrderStatus: каждая пара (from, to) из 3×3 — разрешено/запрещено; **конкурентно** два одинаковых
  перехода → один успех, один `ConcurrentModificationError`, ровно одна запись истории и одно событие.
- Атомарность: сбой при записи outbox (временный триггер) → нет ни заказа, ни истории.
- Владение: чужой заказ → NotFound в getOrder и истории.
- Пагинация: граница страниц, одинаковый `created_at` (tie-break по id), пустая страница, некорректный курсор.
- contracts: границы каждой схемы (min/max/max+1), enum ↔ БД, события ↔ то, что пишет business-logic.
- logger: формат строки, redaction, уровень из env, неверный уровень.
- auth: регистрация (хеш в БД не равен паролю и проверяется argon2; дубль email с другим регистром → EmailTaken);
  вход: верный пароль, неверный пароль и неизвестный email дают одинаковую ошибку; хеш никогда не возвращается.
- refresh: в БД только хеш; ротация (старый отозван, связан с новым); повтор старого → отзыв всей семьи + REUSED;
  истечение по `now` (граница: ровно `expires_at` — истёк); **конкурентно** два обновления одним токеном → одно успешно;
  выход отзывает семью; выход неизвестным токеном — успех без изменений; удаление пользователя каскадно удаляет токены.

## 10. Решения, принятые Claude (проверить при чтении)

- Аутентификация покупателя — JWT (решение пользователя). Здесь — только регистрация и проверка пароля;
  JWT (библиотека `jose`, HS256, access-токен 15 минут, `sub` = userId, секрет `JWT_SECRET` ≥ 32 байт из env) — в public-api.
- Регистрация `POST /auth/register` входит в объём (иначе новых пользователей не завести).
- Refresh-токены (решение пользователя): непрозрачные, хранятся хешем, ротация + обнаружение повторного использования,
  абсолютный срок 30 дней; access-токен сокращён до **15 минут**. Передаются в JSON-теле (клиенты — API; веб-фронтенда
  нет), не в cookie. `POST /auth/refresh` и `POST /auth/logout` — в public-api.
- private-api остаётся под общим `x-api-key` (сервисный доступ бэк-офиса), не JWT.
- Объединение дублей `productId` в заказе вместо отклонения.
- Лимиты: до 50 позиций, quantity до 10000, страница до 100.
- Чужой заказ → 404, а не 403.
- `replayed: true` при повторе по ключу (в HTTP станет `200` вместо `201`).
- Событие на смену цены не создаётся, если цена та же.
- business-logic не логирует (логируют apps).
- `Idempotency-Key` обязателен; колонка NOT NULL, seed получает ключи.
- `outbox_events.version` — отдельная колонка; в `payload` только внутренние данные события.
- business-logic возвращает доменные типы; DTO собирают apps; payload событий валидируется схемами contracts до записи.
- Тестовая инфраструктура БД экспортируется как `@orders/database/testing`.
- Некорректный курсор → `InvalidCursorError` (`INVALID_CURSOR`).
- Документ лежит в `packages/business-logic/docs/` — главный пакет подпроекта; изменения в других пакетах описаны здесь же.

## 11. Оставлено исполнителю

- Формат курсора (base64 от `createdAt|id` или подобное) — непрозрачный для клиента.
- Структура файлов внутри пакетов (по одной ответственности на файл).
- Как именно перечитывать при гонке идемпотентности (отдельная транзакция после P2002).
