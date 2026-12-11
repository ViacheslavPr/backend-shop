# public-api: маршруты (auth, products, orders) и JWT — список задач

Статус: одобрено к выполнению 2026-12-09.
Порядок в каждой задаче: test-writer (тесты первыми, падают по правильной причине) → code-writer → code-reviewer.
Без коммитов. После изменения кода — `graphify update .`.

## Цель

Дать покупателю HTTP-API поверх `@orders/business-logic`: регистрация/вход/refresh/выход (JWT access +
непрозрачный refresh), каталог, оформление заказа с `Idempotency-Key`, свои заказы с пагинацией и история статусов.
Закрыть всё из раздела «Отложено на шаг с маршрутами» плана каркаса.

## Общие ограничения (для всех задач)

- Спецификация: `packages/business-logic/docs/2026-12-09-core-design.md` (§6 сценарии, §7 contracts, §10 JWT).
- Правила: скиллы `project-conventions`, `clean-code`, `typescript-rules`, `real-tests`.
- Тесты — через `app.inject` против реальной `orders_test` (`truncateAll()` в `beforeEach`), полные тела
  `toEqual`, каждый успешный ответ проходит `parse` соответствующей схемы `@orders/contracts` (шов), каждый
  ошибочный — `ProblemDetails.parse`; после отказа — перечитать БД и убедиться, что ничего не записано.
- Маршруты берут БД только из `deps.prisma` (никаких `createPrismaClient` в `src/routes`, `src/auth`).
- Вся валидация входа — только через `parseRequest` (Zod). JSON-схемы Fastify (`schema:` у маршрута) не используем.
- Новых `onSend`-хуков не добавлять (ошибка в них идёт мимо нашего обработчика); заголовки ответа об ошибке
  выставляет `sendProblem`.
- Маршрут-плагины — фабрики `xxxRoutes(deps: AppDeps): FastifyPluginAsync`, регистрируются в `buildApp`.
- DTO-мапперы и `PageDto` — в `apps/public-api/src/dto/` (не в contracts/business-logic). Даты → `toISOString()`.

## Сводка эндпоинтов

| Метод и путь | Auth | Успех | Ошибки |
|---|---|---|---|
| POST /auth/register | — | 201 `TokenResponse` | 400, 409 EMAIL_TAKEN |
| POST /auth/login | — | 200 `TokenResponse` | 400, 401 INVALID_CREDENTIALS |
| POST /auth/refresh | — | 200 `TokenResponse` | 400, 401 INVALID_REFRESH_TOKEN / REFRESH_TOKEN_REUSED |
| POST /auth/logout | — | 204 без тела | 400 |
| GET /products | — | 200 `ProductDto[]` | — |
| GET /products/:id | — | 200 `ProductDto` | 400, 404 |
| POST /orders | Bearer | 201 новый / 200 повтор, `OrderDto` | 400, 401, 409 IDEMPOTENCY_CONFLICT, 422 UNKNOWN_PRODUCTS |
| GET /orders | Bearer | 200 `page(OrderDto)` | 400 (в т.ч. INVALID_CURSOR), 401 |
| GET /orders/:id | Bearer | 200 `OrderDto` | 400, 401, 404 |
| GET /orders/:id/history | Bearer | 200 `OrderStatusHistoryEntryDto[]` | 400, 401, 404 |

Порядок проверок в защищённых маршрутах: аутентификация → разбор params/query/headers/body → сценарий.
То есть без токена ответ 401 даже при невалидном теле.

---

## Задача 1. `RequestValidationError`, `parseRequest`, строгие схемы params/query/headers

Файлы: `src/errors/request-validation-error.ts`, `src/http/parse-request.ts`, `src/http/request-schemas.ts`,
изменение `src/errors/classify-error.ts`; тесты `test/error-handler.test.ts` (правка), `test/request-schemas.test.ts`.

Контракты:
- `class RequestValidationError extends Error` — `readonly issues: readonly { path: readonly PropertyKey[]; message: string }[]`.
- `parseRequest<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema>` — `safeParse`;
  неуспех → `RequestValidationError` с issues из ZodError (path, message — как сейчас).
- Классификатор: `RequestValidationError` → 400 `VALIDATION_FAILED`, `detail: "Request validation failed"`,
  `details.issues`. Ветка `ZodError` удаляется: «сырой» ZodError → 500 `INTERNAL` (как любая ошибка-баг).
- `request-schemas.ts` (строгие версии, contracts не меняем):
  - `CANONICAL_POSITIVE_INTEGER = /^[1-9][0-9]*$/` (только ASCII-цифры, без ведущих нулей, знаков, пробелов, экспоненты, hex).
  - `StrictPageQuery = z.object({ limit: canonical → number 1..100, default 20; cursor: string 1..500, optional })`.
    Значение — только строка: массив (`?limit=1&limit=2`) → 400; пустая строка (`?limit=`) → 400; неизвестные
    параметры игнорируются. Тип выхода должен быть присваиваем `PageQuery` из contracts (`satisfies`/тип-тест).
  - `StrictIdParam = z.object({ id: canonical → number 1..2147483647 })`.
  - `IdempotencyKeyHeader = z.object({ 'idempotency-key': IdempotencyKey })` (схема из contracts).

Решение по `limit`: принимается ровно `/^[1-9][0-9]*$/` и 1..100. Отклоняются: `0`, `101`, `05`, `+5`, `-1`, `5.0`,
`1e1`, `0x10`, ` 5`, `5 `, `١٠` (не-ASCII цифры), `true`, `''`, массив. Те же правила для `:id` (граница int4).

Тесты:
- error-handler: тестовый маршрут вызывает `parseRequest(BodySchema, request.body)` → 400 с точными issues
  (переписать существующий тест «ZodError → 400»); граница валидного тела → 200.
- error-handler: тестовый маршрут бросает «сырой» ZodError (как при разборе внутренних данных) → 500 `INTERNAL`
  без `detail`/`details`, в теле нет текста issues; в логе `error` со стеком и тем же `reqId`.
- `RequestValidationError` с пустыми issues (схема-refine без пути) → 400, `issues: [{ path: [], message }]`.
- request-schemas (`it.each`): каждый принятый/отклонённый `limit` из списка выше; отсутствие `limit` → 20;
  `1`, `100` ✓, `101` ✗; `cursor` длиной 1 и 500 ✓, 0 и 501 ✗; `id` `1` и `2147483647` ✓, `0`, `2147483648`, `01`, `1e1` ✗.
- Шов с contracts: для `'1'`, `'20'`, `'100'` результат `StrictPageQuery` равен результату `PageQuery.parse`;
  значения, которые `PageQuery` принимает, а мы — нет (`'0x10'`, `'1e1'`, `' 5'`, `'+5'`, `'05'`), явно перечислены (фиксируют ужесточение).
- `IdempotencyKeyHeader`: 1 и 200 символов ✓; `''`, 201 символ, пробел внутри, `'a, b'` (так Node склеивает
  повторный заголовок), не-ASCII (`'ключ'`), отсутствие → ✗ с путём `['idempotency-key']`.

## Задача 2. Конфиг `JWT_SECRET`, часы в `AppDeps`, модуль access-токена (`jose`)

Файлы: `package.json` (зависимость `jose` **6.3.1** — последняя стабильная по `npm view jose version` на 2026-12-09;
перед использованием API сверить с Context7), `src/config.ts`, `.env.example`, `src/app.ts`, `src/server.ts`,
`src/auth/access-token.ts`; тесты `test/config.test.ts`, `test/server.test.ts`, `test/access-token.test.ts`,
новый `test/support/build-test-app.ts` (общая сборка приложения для тестов) и правка существующих вызовов `buildApp`.

Контракты:
- `AppConfig.jwtSecret: string`; env `JWT_SECRET` обязателен, `Buffer.byteLength(value, 'utf8') >= 32`, иначе
  `ConfigError` с именем переменной (значение секрета в сообщение не попадает).
- `.env.example`: `JWT_SECRET=` dev-only значение ≥ 32 байт с комментарием «только для разработки».
- `AppDeps` = `{ prisma, logger, jwtSecret: string, now: () => Date }`. `server.ts` передаёт `() => new Date()`.
  Все «сейчас» в маршрутах (JWT, `issue/rotate/revokeRefreshToken`) берутся только из `deps.now()`.
- `ACCESS_TOKEN_TTL_SECONDS = 900`.
- `signAccessToken(secret: string, input: { userId: number; now: Date }): Promise<string>` — HS256,
  защищённый заголовок `{ alg: 'HS256', typ: 'JWT' }`, payload ровно `{ sub: String(userId), iat, exp }`,
  `iat = Math.floor(now / 1000)`, `exp = iat + 900`.
- `verifyAccessToken(secret: string, input: { token: string; now: Date }): Promise<number>` — `jwtVerify` с
  `algorithms: ['HS256']`, `currentDate: now`, обязательные `sub`/`iat`/`exp`, без допуска по времени;
  `sub` должен совпасть с `/^[1-9][0-9]*$/` и быть ≤ 2147483647. Любой отказ → `UnauthorizedError`
  (`src/errors/unauthorized-error.ts`, `extends Error`, без деталей причины; создаётся в этой задаче,
  классифицируется в задаче 3).

Тесты:
- config: нет `JWT_SECRET` → ошибка с `JWT_SECRET`; 31 ASCII-байт ✗, 32 ✓; 15 кириллических символов (30 байт) ✗,
  16 кириллических (32 байта, но 16 символов) ✓ — проверяет байты, а не символы; текст ошибки не содержит значение.
  Существующие тесты конфигурации дополняются `JWT_SECRET`.
- server: процесс без `JWT_SECRET` → exit 1 и `JWT_SECRET` в выводе; с ним — `/health` 200 (существующий тест).
- sign: декодированные заголовок и payload равны ожидаемым целиком; `now` с 999 мс — `iat` округлён вниз.
- verify, граница срока: `now = iat + 899 с` → userId; `iat + 900 с` (ровно `exp`) → отказ.
- verify, отказы (`it.each`, токены собираются в тесте через `jose`): чужой секрет; изменённый payload;
  HS512 тем же секретом; `alg: none` (UnsecuredJWT); нет `exp`; нет `sub`; `sub` числом; `sub` `'0'`, `'01'`,
  `'-1'`, `'abc'`, `'2147483648'`; мусор `'a.b.c'`; пустая строка. `sub '2147483647'` ✓ (граница).
- Существующие тесты (`error-handler`, `request-id`) переходят на `build-test-app.ts` и остаются зелёными.

## Задача 3. Bearer-аутентификация и 401 `UNAUTHORIZED`

Файлы: `src/auth/authenticate.ts`, `src/errors/classify-error.ts`, `src/errors/problem.ts`; тест `test/authenticate.test.ts`.

Контракты:
- `authenticate(request: FastifyRequest, deps: Pick<AppDeps, 'jwtSecret' | 'now'>): Promise<number>` — читает
  `Authorization`, ожидает `<scheme> <token>`: схема `Bearer` без учёта регистра, ровно один пробел, токен без
  пробелов; иначе `UnauthorizedError`. Вызывается первой строкой каждого защищённого обработчика (без
  `decorateRequest` и расширения типов). БД не трогает (stateless).
- `ProblemSpec` получает необязательное `headers: Readonly<Record<string, string>>`; `sendProblem` их выставляет.
- Классификатор: `UnauthorizedError` → 401, `code: "UNAUTHORIZED"`, `detail: "Authentication required"`,
  без `details`, `headers: { 'www-authenticate': 'Bearer' }`. Лог `info`. Доменные 401 (`INVALID_CREDENTIALS`,
  токены refresh) остаются без `WWW-Authenticate` — это не Bearer-ресурс.

Тесты (тестовый маршрут `GET /__test/me` → `{ userId }`):
- валидный токен → 200 `{ userId }`; `bearer <token>` и `BEARER <token>` ✓.
- 401 (`it.each`): нет заголовка; `Bearer`; `Bearer ` ; `Bearer  <token>` (два пробела); `Basic <token>`;
  `Bearer a b`; `<token>` без схемы; просроченный (через `now`); подписан чужим секретом.
- Все 401 — одно и то же тело (кроме `requestId`), полностью: `{ type, title: "Unauthorized", status: 401,
  code: "UNAUTHORIZED", detail: "Authentication required", instance, requestId }`, заголовок
  `www-authenticate: Bearer`, `application/problem+json`, `ProblemDetails.parse` ✓.
- Токен для несуществующего userId проходит `authenticate` (stateless) — фиксируем поведение.
- Лог: ни одна строка лога запроса не содержит значение токена; 401 залогирован на `info` с `reqId`.
- Доменная `InvalidCredentialsError` → 401 без заголовка `www-authenticate` (регрессия).

## Задача 4. Маршруты `/auth/*`

Файлы: `src/routes/auth.ts`, `src/auth/issue-tokens.ts`, `src/dto/token-response.ts`; тесты `test/auth-routes.test.ts`,
`test/issue-tokens.test.ts`.

Контракты:
- `issueTokens(deps: AppDeps, userId: number): Promise<TokenResponse>` — `signAccessToken` + `issueRefreshToken`
  с `now = deps.now()`. Prisma `P2003` (пользователь удалён между проверкой и выдачей) → `InvalidCredentialsError`
  (401, не раскрываем причину); прочие ошибки — без изменений.
- `toTokenResponse({ accessToken, refreshToken, refreshExpiresAt: Date }): TokenResponse` — `tokenType: 'Bearer'`,
  `expiresIn: 900`, `refreshExpiresAt` ISO.
- register: `parseRequest(RegisterRequest)` → `registerUser` → `issueTokens` → **201** `TokenResponse`.
- login: `parseRequest(LoginRequest)` → `verifyCredentials` → `issueTokens` → 200.
- refresh: `parseRequest(RefreshRequest)` → `rotateRefreshToken({ now })` → новый access для `userId` → 200;
  `refreshExpiresAt` = срок семьи (не продлевается).
- logout: `parseRequest(LogoutRequest)` → `revokeRefreshToken({ now })` → **204** без тела. Access-токен не нужен.
  Выход уже ротированным токеном отзывает всю семью (решение пользователя, оставляем).

Тесты:
- register: 201, `TokenResponse.parse` ✓, `accessToken` проверяется `verifyAccessToken` → id нового пользователя;
  в БД пользователь с email `anna@example.com` из `'  Anna@Example.COM '`, хеш ≠ паролю; одна строка
  `refresh_tokens`, `token_hash` ≠ токену; выданный refresh работает на `/auth/refresh`.
- register, границы: пароль 11 ✗ / 12 ✓ / 128 ✓ / 129 ✗; name `'   '` ✗, 200 ✓, 201 ✗; невалидный email ✗;
  без тела ✗ (400 VALIDATION_FAILED); `text/plain` → 415. После каждого отказа пользователей 0.
- register: тот же email в другом регистре → 409 `EMAIL_TAKEN`, пользователь один; **конкурентно** два
  register одного email → статусы `[201, 409]`, пользователь один.
- login: 200; неверный пароль и неизвестный email → одинаковые тела 401 `INVALID_CREDENTIALS` (кроме `requestId`);
  email нормализуется; пароль `''` и 129 символов → 400.
- issueTokens: несуществующий userId → `InvalidCredentialsError` (P2003 преобразован), строк в `refresh_tokens` 0.
- refresh: 200, старый токен в БД отозван и связан с новым; `refreshExpiresAt` равен прежнему; повтор старого →
  401 `REFRESH_TOKEN_REUSED`, после чего и новый → 401 (семья отозвана); неизвестный → 401 `INVALID_REFRESH_TOKEN`;
  срок по `deps.now`: ровно `expiresAt` → 401, на 1 мс раньше → 200; пользователь удалён → 401 `INVALID_REFRESH_TOKEN`;
  токен `''` и 513 символов → 400, 512 ✓ (как неизвестный → 401); **конкурентно** два refresh одним токеном →
  один 200, один 401 `REFRESH_TOKEN_REUSED`.
- logout: 204 и пустое тело; затем refresh этим токеном → 401 `INVALID_REFRESH_TOKEN`; неизвестный токен → 204,
  БД не изменилась; повторный logout → 204; logout старым (ротированным) токеном → текущий токен семьи тоже 401;
  access-токен после logout действует до `exp` (stateless, фиксируем).
- Лог-редакция: после register/login/refresh/logout и отказа валидации с паролем весь текст лога не содержит
  ни пароля, ни refresh-, ни access-токенов.

## Задача 5. Каталог: `GET /products`, `GET /products/:id`

Файлы: `src/routes/products.ts`, `src/dto/product-dto.ts`; тест `test/products-routes.test.ts`.

Контракты: `toProductDto(product: Product): ProductDto`. Маршруты публичные; заголовок `Authorization` игнорируется.
`:id` — через `StrictIdParam`.

Тесты:
- пустой каталог → `[]`; три товара → массив, отсортированный по id, значения равны строкам БД (ISO-время);
  `z.array(ProductDto).parse` ✓.
- `/products/:id`: существующий → полное тело; `2147483647` → 404 `{ entity: "product" }`; `0`, `-1`, `01`, `1e1`,
  `abc`, `2147483648` → 400 VALIDATION_FAILED с путём `['id']`.
- С мусорным `Authorization: Bearer x` → 200 (каталог публичный).

## Задача 6. `POST /orders` с `Idempotency-Key`

Файлы: `src/routes/orders.ts` (создание), `src/dto/order-dto.ts`; тест `test/create-order-route.test.ts`,
`test/support/auth.ts` (регистрация пользователя и получение access-токена через HTTP).

Контракты:
- `toOrderDto(order: Order): OrderDto` (`createdAt` ISO, items в порядке productId).
- Обработчик: `authenticate` → `parseRequest(IdempotencyKeyHeader, headers)` → `parseRequest(CreateOrderRequest, body)`
  → `createOrder({ userId, idempotencyKey, items })` → `201` или `200` при `replayed`, тело одинаковое.
- `NotFoundError` с `entity === 'user'` (токен валиден, пользователь удалён) → `UnauthorizedError` (401).
- Лишние поля тела игнорируются (поведение `z.object`).

Тесты:
- 201: полное тело `OrderDto` (цены из БД, `totalMinor`), `OrderDto.parse` ✓; в БД один заказ, его позиции,
  история `null → CREATED`, одно событие outbox `order.created`.
- повтор с тем же ключом и телом → 200, тело равно первому, строк не прибавилось; тот же ключ, другие позиции →
  409 `IDEMPOTENCY_CONFLICT`, БД без изменений; тот же ключ другим пользователем → 201 (ключ на пользователя).
- дубль productId `[{1,2},{1,3}]` → одна позиция quantity 5.
- неизвестные товары → 422 `{ productIds: [...] }` точно, ничего не записано.
- тело: items 0 ✗, 1 ✓, 50 ✓, 51 ✗; quantity 0 ✗ / 1 ✓ / 10000 ✓ / 10001 ✗; productId 0 ✗; без тела ✗.
- ключ: отсутствует, `''`, 201 символ, с пробелом, `'ключ'` → 400 с путём `['idempotency-key']`; 200 символов ✓.
- без токена и с невалидным телом → 401 (аутентификация раньше валидации); заказов 0.
- пользователь удалён после выдачи токена → 401 `UNAUTHORIZED`, заказов 0.
- **конкурентно** 5 запросов с одним ключом и телом → ровно один 201, остальные 200, все тела равны, заказ один;
  **конкурентно** два запроса с одним ключом и разными телами → `[201, 409]`, заказ один.

## Задача 7. Чтение заказов: `GET /orders`, `/orders/:id`, `/orders/:id/history`

Файлы: `src/routes/orders.ts` (чтение), `src/dto/page-dto.ts`, `src/dto/status-history-dto.ts`;
тест `test/read-orders-routes.test.ts`.

Контракты:
- `interface PageDto<T> { items: T[]; nextCursor: string | null }`;
  `toPageDto<T, U>(page: Page<T>, mapItem: (item: T) => U): PageDto<U>`.
- `toStatusHistoryEntryDto(entry: StatusHistoryEntry): OrderStatusHistoryEntryDto`.
- `GET /orders`: `authenticate` → `parseRequest(StrictPageQuery, request.query)` → `listUserOrders` → `PageDto<OrderDto>`.
- `GET /orders/:id`, `/orders/:id/history`: `StrictIdParam`; чужой и несуществующий → 404 `{ entity: "order" }`
  (одинаковые тела, кроме `requestId`/`instance`).

Тесты:
- список: 0 заказов → `{ items: [], nextCursor: null }`; 3 заказа, `limit=2` → 2 новейших + курсор, по курсору →
  1 заказ и `null`; заказы другого пользователя не попадают; `page(OrderDto).parse` ✓.
- по умолчанию 20: 21 заказ → 20 и курсор; `limit=100` ✓, `101`, `0`, `05`, `1e1`, `0x10`, `?limit=1&limit=2` → 400;
  `cursor=zzz` → 400 `INVALID_CURSOR`; пустой `cursor=` → 400 VALIDATION_FAILED.
- `/orders/:id`: свой → полное тело, цены — на момент заказа (после `updateProductPrice` не меняются);
  чужой → 404 и тело совпадает с несуществующим; `0`, `2147483648` → 400.
- history: новый заказ → `[{ fromStatus: null, toStatus: "CREATED", changedAt }]`; после `changeOrderStatus`
  CREATED→CONFIRMED → две записи по порядку, `changedAt` равны значениям из БД; чужой → 404;
  `z.array(OrderStatusHistoryEntryDto).parse` ✓.
- все три маршрута без токена → 401 `UNAUTHORIZED` с `www-authenticate`.
- Лог: строка лога `GET /orders` с Bearer не содержит токена.

---

## Решения, принятые мной (можно поправить)

1. `POST /auth/register` сразу выдаёт токены (201 `TokenResponse`) — не нужен новый `UserDto` в contracts.
2. `logout` не требует access-токена (refresh — достаточное доказательство), отвечает 204 всегда (не раскрывает состояние).
3. P2003 при выдаче refresh → `INVALID_CREDENTIALS` 401 (как неизвестный email); удалённый пользователь при
   `POST /orders` → `UNAUTHORIZED` 401.
4. Схема `Bearer` без учёта регистра (RFC 7235), ровно один пробел; `WWW-Authenticate: Bearer` только у `UNAUTHORIZED`.
5. Access-токен stateless: guard не ходит в БД; после logout действует до истечения (≤ 15 мин).
6. Каталог публичный, без пагинации (`listProducts` возвращает все), ответ — массив.
7. Строгие `limit`/`:id` — в public-api; `PageQuery`/`IdParam` в contracts не меняются (их `coerce` остаётся для других потребителей).
8. Невалидный `:id` → 400 VALIDATION_FAILED, а не 404.
9. Неизвестные query-параметры и лишние поля тела игнорируются.
10. Часы — `AppDeps.now`, секрет — `AppDeps.jwtSecret` (строка; ключ кодируется внутри `access-token.ts`).

## Не входит

- private-api (`x-api-key`), cache, worker; CORS, rate limiting, `Location` у 201.
- «Выйти на всех устройствах», смена/сброс пароля, роли.
- Изменения business-logic и contracts (кроме случая, если ревью обнаружит несовместимость — тогда стоп и вопрос пользователю).
- OpenAPI/документация эндпоинтов.

---

## Изменения при реализации (имеют приоритет над текстом выше)

1. `IdempotencyKeyHeader` = `NonEmptyString.pipe(IdempotencyKey)`: пустой заголовок даёт ровно одну
   ошибку (`too_small`), правила длины и символов по-прежнему берутся из contracts.
2. Парсер `text/plain` Fastify отключён для всего приложения: API принимает только JSON, иначе 415
   `UNSUPPORTED_MEDIA_TYPE`.
3. `/auth/refresh` подписывает новый access-токен сам (сохраняет семейство и срок refresh-токена),
   а не через `issueTokens`.
4. JWT при проверке дополнительно требует `typ: "JWT"` и ограничивает срок жизни 900 с (`maxTokenAge`):
   токен с `iat` в будущем или `exp > iat + 900` отклоняется. Минимум 32 байта для `JWT_SECRET` проверяется после trim (пробелы по краям не считаются).
5. Ошибка внешнего ключа (P2003) определяется хелпером `isForeignKeyViolation` из `@orders/business-logic`
   (рядом с `isUniqueViolation`).

### Принятые ограничения

- Регистрация коммитит пользователя до выдачи токенов: если выдача упала, пользователь уже создан;
  повторная регистрация даст 409, но вход работает.
- Пользователь с ещё живым access-токеном, удалённый из БД, получит 400 на невалидное тело раньше, чем 401
  (валидация идёт до обращения к БД).
- Гонка «пользователя удалили между проверкой и вставкой заказа» даст 500 (P2003 не отображается).
  Пользователя с заказами удалить нельзя (Restrict), окно крайне мало.
- Access-токен stateless: после выхода он живёт до 15 минут.
