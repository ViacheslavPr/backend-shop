# private-api + cache (Redis) — список задач (подпроект 3)

Статус: одобрено к выполнению 2026-12-09.
Порядок в каждой задаче: test-writer (тесты первыми, падают по правильной причине) → code-writer → code-reviewer.
Без коммитов. После изменения кода — `graphify update .`. `docker compose up -d` запускает контроллер (никогда `down -v`).

## Цель

1. Вынести общую HTTP-инфраструктуру public-api в пакет `@orders/http-kit`, чтобы private-api её не копировал.
2. Дать бэк-офису `apps/private-api` под `x-api-key`: создание товаров, смена цены, заказы по статусу,
   заказ и его история, смена статуса по правилам.
3. Кеш каталога в Redis (`@orders/cache`): public-api читает `GET /products*` через кеш (cache-aside),
   private-api сбрасывает ключи после коммита. Недоступный Redis никогда не роняет запрос.

## Общие ограничения (для всех задач)

- Спецификация: `packages/business-logic/docs/2026-12-09-core-design.md`; образец — оба плана в `apps/public-api/docs/`
  (включая разделы «Изменения при реализации» — они действуют и здесь).
- Правила: скиллы `project-conventions`, `clean-code`, `typescript-rules`, `real-tests`.
- Тесты — `app.inject` против реальной `orders_test` (`truncateAll()` в `beforeEach`) и реального Redis в БД-индексе **15**
  (`flushTestRedis()` в `beforeEach`). Полные тела `toEqual`; каждый успешный ответ проходит `parse` схемы
  `@orders/contracts`, каждый ошибочный — `ProblemDetails.parse` (через `expectProblem`); после отказа — перечитать БД
  (и, где важно, Redis) и убедиться, что ничего не изменилось. Моков Redis/Prisma нет.
- Вся валидация входа — `parseRequest` (Zod); `schema:` у маршрутов Fastify не используем; новых `onSend`-хуков нет.
- Маршрут-плагины — фабрики `xxxRoutes(deps: AppDeps): FastifyPluginAsync`. БД — только `deps.prisma`, Redis — только `deps.redis`.
- Версии: `ioredis` **6.1.1** (`npm view ioredis version` на 2026-12-09, dist-tag latest); образ `redis:8.12-alpine`
  (последняя стабильная 8.12.2 по Docker Hub на 2026-12-09). fastify/zod/vitest/typescript/@types/node — те же версии,
  что в `apps/public-api/package.json`. API ioredis перед использованием сверить с Context7 (`/redis/ioredis`).
- Корневой `pnpm test` (`pnpm -r --workspace-concurrency=1 test`) прогоняет все пакеты последовательно и остаётся зелёным
  после каждой задачи. Каждый новый пакет получает скрипты `test` (`vitest run`) и `tsc` (`tsc --noEmit`).

## Сводка эндпоинтов private-api (порт по умолчанию 3001)

| Метод и путь | Успех | Ошибки |
|---|---|---|
| GET /health | 200 `{ status: "ok" }` (без ключа) | — |
| POST /products | 201 `ProductDto` | 400, 401, 415 |
| PATCH /products/:id/price | 200 `ProductDto` | 400, 401, 404 `{ entity: "product" }` |
| GET /orders?status=&limit=&cursor= | 200 `page(OrderDto)` | 400 (в т.ч. INVALID_CURSOR), 401 |
| GET /orders/:id | 200 `OrderDto` (любого пользователя) | 400, 401, 404 `{ entity: "order" }` |
| GET /orders/:id/history | 200 `OrderStatusHistoryEntryDto[]` | 400, 401, 404 |
| POST /orders/:id/status | 200 `OrderDto` | 400, 401, 404, 409 INVALID_STATUS_TRANSITION / CONCURRENT_MODIFICATION |

Порядок проверок: `x-api-key` → params → query → body → сценарий (без ключа 401 даже при невалидном теле).
401 — тело `{ type, title: "Unauthorized", status: 401, code: "UNAUTHORIZED", detail: "Authentication required",
instance, requestId }` **без** `WWW-Authenticate`. Неизвестный маршрут → 404 `ROUTE_NOT_FOUND` без проверки ключа.

---

## Задача 1. Пакет `@orders/http-kit`: вынос общей инфраструктуры из public-api

Файлы (новый пакет `packages/http-kit`, `package.json` с `exports`: `"."` → `src/index.ts`, `"./testing"` →
`src/testing/index.ts`; зависимости `fastify`, `zod`, `@orders/business-logic`, `@orders/contracts`, `@orders/logger`):
- переезжают из `apps/public-api/src` без изменения поведения: `request-id.ts`; `errors/{classify-error,
  domain-error-status, error-handler, problem, request-validation-error, unauthorized-error}.ts`;
  `http/{parse-request, status}.ts`; `shutdown.ts` → `server/shutdown.ts`;
  `dto/{product-dto, order-dto, page-dto, status-history-dto}.ts` (нужны обоим сервисам, см. «Решения» п.1);
- `http/request-schemas.ts` — только `CANONICAL_POSITIVE_INTEGER`, `MAX_INT4`, `StrictPageQuery`, `StrictIdParam`
  (`IdempotencyKeyHeader` остаётся в public-api);
- новое: `app/create-http-app.ts`, `config/{config-error, env-schemas, parse-env}.ts`, `server/start-server.ts`,
  `testing/{log-sink, problem, free-port, service-process}.ts`.

Контракты:
- `createHttpApp(options: { logger: FastifyBaseLogger }): FastifyInstance` — всё, что сейчас в `buildApp` кроме
  маршрутов сервиса: `genReqId`, `frameworkErrors`, `onRequest` с эхо `x-request-id`, `setErrorHandler(handleError)`,
  `setNotFoundHandler`, удаление парсера `text/plain`, `GET /health`.
- `UnauthorizedError(challenge?: string)` — `readonly challenge: string | undefined`. Классификатор: 401 `UNAUTHORIZED`,
  `detail: "Authentication required"`, заголовок `www-authenticate: <challenge>` **только** если `challenge` задан.
  public-api `authenticate` бросает `new UnauthorizedError('Bearer')` — ответ байт-в-байт прежний.
- Конфиг: `ConfigError`; `boundedIntegerSchema(min, max)`; `baseEnvShape(defaultPort: number)` — `PORT`, `HOST`,
  `DATABASE_URL`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS` (правила и значения по умолчанию как сейчас);
  `minBytesSecretSchema(minBytes: number)` (проверка байтов после trim, значение в сообщение не попадает);
  `parseEnv<Schema extends z.ZodType>(schema: Schema, env): z.output<Schema>` → `ConfigError` с прежним форматом
  `Invalid environment variables:\n  KEY: message`. `BaseConfig` = `{ port, host, databaseUrl, logLevel?, shutdownTimeoutMs }`.
- `server/start-server.ts`: `loadConfigOrExit<T>(load: () => T): T`, `handleShutdownSignals(handler)`,
  `listenOrExit(app, deps: ShutdownDeps, address: { port; host })` — логика из `server.ts` public-api.
- `testing`: `createLogSink()` → `{ destination, rawLines, logLines() }`, `isLogLine`, `UUID_V4`, `LogLine`,
  `expectProblem`, `bodyOf`, `freePort()`, `startServiceProcess({ cwd, env })` (спавн `node src/server.ts`, ожидание
  строки готовности, `output()`, `exited`) — из `public-api/test/server.test.ts`.
- public-api: `app.ts` = `createHttpApp` + регистрация `auth/product/order` маршрутов; `config.ts` = `baseEnvShape(3000)`
  + `JWT_SECRET: minBytesSecretSchema(32)`; `server.ts` использует `start-server.ts`. Импорты переписаны на `@orders/http-kit`.

Тесты:
- В `packages/http-kit/test/` переезжают (с тестовым приложением на `createHttpApp` + тестовые маршруты вместо
  `buildTestApp`): `request-id`, `error-handler`, `parse-request`, `request-schemas` (кроме `IdempotencyKeyHeader`),
  `shutdown`, общая часть `config` (PORT/HOST/SHUTDOWN_TIMEOUT_MS/DATABASE_URL/LOG_LEVEL/формат/ConfigError).
  http-kit-тесты не ходят в БД (без globalSetup).
- Новое в http-kit: `UnauthorizedError()` → 401 без `www-authenticate`; `UnauthorizedError('Bearer')` → с заголовком
  `Bearer`; оба тела полностью равны (кроме `requestId`); `parseEnv` на схеме с `minBytesSecretSchema` для произвольного
  имени переменной сообщает это имя и не содержит значение.
- В public-api остаются сервисные: `config` (JWT_SECRET, `.env.example`-шов), `IdempotencyKeyHeader`, `authenticate`,
  `access-token`, `issue-tokens`, все маршрутные, `server` (на `startServiceProcess`).
- Критерий: сумма тестов public-api + http-kit ≥ 455, ни один тест не удалён без переноса; все зелёные;
  `pnpm --filter @orders/public-api tsc` и `pnpm --filter @orders/http-kit tsc` чистые; в `apps/public-api/src` не
  осталось файлов-дублей перенесённых модулей.

## Задача 2. Пакет `@orders/cache`: Redis в compose, клиент, тестовый guard, read-through и инвалидация

Файлы: `compose.yaml` (сервис `redis`), `packages/cache/{package.json, tsconfig.json, vitest.config.ts, .env.example}`,
`src/{index, redis-client, redis-url, read-through, invalidate, catalog-cache, catalog-keys}.ts`,
`src/testing/{index, redis-guard, prepare, flush}.ts` (export `"./testing"`, `"./testing/prepare"`); тесты в `test/`.

compose: `redis: image redis:8.12-alpine`, `ports: "6380:6379"`, `command: ["redis-server", "--save", "", "--appendonly", "no"]`
(кеш, без персистентности), `healthcheck: ["CMD", "redis-cli", "ping"]` interval 2s / timeout 3s / retries 30.
`.env.example`: `REDIS_URL=redis://localhost:6380/0`, `TEST_REDIS_URL=redis://localhost:6380/15` (контроллер копирует в `.env`).

Контракты:
- `RedisUrl` — Zod-схема: `z.url({ protocol: /^rediss?$/ })`; экспортируется для конфигов сервисов.
- `createRedisClient(url: string, log: CacheLog): Redis` — ioredis с `enableOfflineQueue: false` (нет соединения →
  команда сразу ошибка), `maxRetriesPerRequest: 0`, `commandTimeout: 200` (`REDIS_COMMAND_TIMEOUT_MS`),
  `connectTimeout: 1000`, `retryStrategy: (times) => Math.min(times * 200, 2000)`; обработчик `'error'` →
  `log.warn({ err }, 'redis connection error')` (без него ioredis пишет в консоль).
- `interface CacheLog { warn(context: object, message: string): void }`; `interface CacheDeps { redis: Redis; log: CacheLog }`.
- Ключи (`catalog-keys.ts`): `CATALOG_GENERATION_KEY = 'orders:v1:products:generation'`,
  `productListKey() = 'orders:v1:products:list'`, `productKey(id) = 'orders:v1:products:${id}'`. `v1` — версия формата
  значения; при изменении `ProductDto` поднимается.
- `readThrough<T>(deps: CacheDeps, spec: { key; schema: z.ZodType<T>; ttlSeconds; load: () => Promise<T> }): Promise<T>`:
  1. `MGET generation key`; ошибка Redis → `warn({ err, op: 'read', key }, 'cache unavailable')`, вернуть `load()` без записи.
  2. значение есть, `JSON.parse` + `schema.safeParse` успешны → вернуть (hit). Иначе — `warn({ op: 'decode', key }, 'cache entry invalid')`, как miss.
  3. `load()`; его исключение пробрасывается, ничего не пишется (404 не кешируется).
  4. Lua-CAS через `redis.eval`: `SET key json EX ttl` **только если** `GET generation` (отсутствует = `'0'`) равен
     прочитанному на шаге 1. Ошибка → `warn({ err, op: 'write', key }, 'cache unavailable')`, результат всё равно возвращается.
- `invalidate(deps: CacheDeps, keys: readonly string[]): Promise<void>` — `MULTI INCR generation; DEL ...keys; EXEC`;
  ошибка (в т.ч. ошибка внутри результата `exec`) → `warn({ err, op: 'invalidate', keys }, 'cache unavailable')`, не бросает.
- `catalog-cache.ts`: `CATALOG_TTL_SECONDS = 60`; `cachedProductList(deps, load: () => Promise<ProductDto[]>)`,
  `cachedProduct(deps, productId, load: () => Promise<ProductDto>)` (схемы `z.array(ProductDto)` / `ProductDto`);
  `invalidateProductList(deps)` → ключ списка; `invalidateProduct(deps, productId)` → ключ товара **и** списка.
- Тестовая инфраструктура (по образцу `@orders/database/testing`): загружает `packages/cache/.env`
  (`process.loadEnvFile`), `testRedisUrl`; guard `resolveTestRedisDb(testUrl, devUrl)`: индекс БД из пути
  `TEST_REDIS_URL` обязан быть ровно `15` (`TEST_REDIS_DB`), отсутствующий путь = 0 → отказ, и отличаться от индекса
  `REDIS_URL` → иначе `UnsafeTestRedisError`; `assertConnectedToDb(redis, 15)` — живая проверка через `CLIENT INFO`
  (поле `db=15`); `prepareTestRedis()` (guard + `PING` + живая проверка) — для `globalSetup`;
  `flushTestRedis(redis)` — живая проверка, затем `FLUSHDB` (только текущий индекс; `FLUSHALL` запрещён).

Тесты:
- guard (`it.each`): `/15` ✓; `/0`, без пути, `/14`, `/abc`, невалидный URL ✗ с точным сообщением; `TEST_REDIS_URL` и
  `REDIS_URL` оба `/15` ✗; `flushTestRedis` на клиенте, подключённом к `/0`, бросает `UnsafeTestRedisError` и
  **не** удаляет ключ, заранее записанный в БД 0 (ключ удаляется в `finally`).
- `flushTestRedis` чистит БД 15, ключ в БД 14 остаётся (containment).
- `RedisUrl`: `redis://h:1/0`, `rediss://h` ✓; `http://h`, `''`, `localhost:6380` ✗.
- readThrough: miss → `load` вызван 1 раз, в Redis JSON равен результату, `TTL` в 1..60; повтор → hit, `load` не
  вызван; значение в Redis вручную заменено на `'not json'` и на JSON, не проходящий схему (`priceMinor: "1"`) →
  результат из `load`, warn `cache entry invalid`, запись перезаписана корректной.
- `load` бросает `NotFoundError('product')` → та же ошибка наружу, `EXISTS key` = 0.
- **Гонка (детерминированно):** `load` внутри себя вызывает `invalidateProduct` (писатель закоммитил и сбросил между
  чтением из БД и записью в кеш) и возвращает «старое» значение → после readThrough ключ отсутствует; следующий вызов
  снова зовёт `load` и кеширует «новое». Контроль: без инвалидации внутри `load` ключ записан.
- invalidate: оба ключа удалены, `generation` увеличен на 1 за вызов; ключ другого товара цел (containment);
  `invalidateProductList` не трогает ключ товара.
- Redis недоступен (клиент на закрытый порт из `freePort()`): readThrough возвращает результат `load`, warn
  `op: 'read'`, исключения нет; invalidate резолвится, warn `op: 'invalidate'`.
- Redis завис: второе соединение делает `CLIENT PAUSE 600 ALL`; readThrough завершается результатом `load` за < 600 мс,
  warn с ошибкой таймаута команды (сообщение ioredis сверить с Context7).

## Задача 3. public-api: каталог через кеш, `REDIS_URL`

Файлы: `apps/public-api/{package.json (+@orders/cache), .env.example, src/config.ts, src/app.ts, src/server.ts,
src/routes/products.ts, test/global-setup.ts, test/support/build-test-app.ts}`; тест `test/products-cache.test.ts`,
правки `test/config.test.ts`, `test/server.test.ts`.

Контракты:
- `REDIS_URL` обязателен (`RedisUrl`); `AppConfig.redisUrl`; `.env.example`: `REDIS_URL=redis://localhost:6380/0`.
- `AppDeps` + `readonly redis: Redis`. `server.ts`: `createRedisClient(config.redisUrl, logger)`; `disconnect` в
  shutdown = `prisma.$disconnect()`, затем `redis.disconnect()` (синхронный, не ждёт сервер — кеш нечего дописывать).
  Старт не ждёт Redis: недоступный Redis не мешает запуску.
- `GET /products` → `cachedProductList({ redis: deps.redis, log: request.log }, загрузка из listProducts → toProductDto)`;
  `GET /products/:id` → `parseRequest(StrictIdParam)` **до** кеша → `cachedProduct(...)`. Тела ответов не меняются.
- `buildTestApp`: Redis-клиент на `testRedisUrl`, `close()` отключает и его; `globalSetup` дополнительно вызывает
  `prepareTestRedis()`; `beforeEach` во всех файлах с приложением — `flushTestRedis`.

Тесты (`products-cache.test.ts`):
- первый `GET /products` → 200; в Redis под `orders:v1:products:list` JSON, равный телу; `TTL` 1..60.
- hit доказывается: цена изменена напрямую через `prisma.product.update` (в обход инвалидации) → повторный GET отдаёт
  прежнее тело; после `flushTestRedis` — новое.
- `/products/:id`: ключ `orders:v1:products:<id>`; 404 → ключ не создан, повтор тоже 404; невалидный `:id` → 400, в
  Redis ни одного ключа (`DBSIZE` = 0).
- Redis недоступен (`buildTestApp` с клиентом на закрытый порт): оба маршрута 200 с телами, равными данным БД;
  в логе строка `level: 40`, `msg: 'cache unavailable'`, `op: 'read'`, тот же `reqId`, что в `x-request-id`; 404 при
  недоступном Redis остаётся 404.
- Клиент отключён посреди жизни приложения (`redis.disconnect()` после первого успешного запроса) → следующий запрос 200.
- config: без `REDIS_URL` → ошибка с `REDIS_URL`; `http://x` ✗; `.env.example`-шов остаётся зелёным.
- server: процесс с `REDIS_URL` на закрытый порт стартует, `/health` 200 и `GET /products` 200; SIGTERM → exit 0.
- Все прежние тесты public-api зелёные.

## Задача 4. Каркас `apps/private-api` и аутентификация `x-api-key`

Файлы: `apps/private-api/{package.json (@orders/private-api; deps @orders/http-kit, business-logic, contracts, database,
logger, cache, fastify, zod, ioredis), tsconfig.json, vitest.config.ts (как в public-api), .env.example}`,
`src/{app, server, config}.ts`, `src/auth/{api-key, require-api-key}.ts`; тесты `test/{config, server, api-key,
require-api-key}.test.ts`, `test/global-setup.ts` (`prepareTestDatabase` + `prepareTestRedis`),
`test/support/build-test-app.ts`.

Контракты:
- Конфиг: `baseEnvShape(3001)` + `REDIS_URL: RedisUrl` + `PRIVATE_API_KEY`: печатный ASCII `/^[\x21-\x7E]+$/`
  длиной ≥ 32 (значит ≥ 32 байт и без пробелов по краям). Сообщения: `must be at least 32 bytes`,
  `must contain printable ASCII only`; значение ключа в сообщение не попадает. `AppConfig.apiKey`.
- `.env.example`: `PORT=3001`, `HOST`, `DATABASE_URL`, `REDIS_URL=redis://localhost:6380/0`,
  `PRIVATE_API_KEY=` dev-only ≥ 32 символов с комментарием «только для разработки», `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS`.
- `AppDeps` = `{ prisma, logger, redis: Redis, apiKey: string }`. `SERVICE_NAME = 'private-api'`.
- `digestApiKey(key: string): Buffer` — SHA-256 от UTF-8. `isApiKeyValid(provided: unknown, expectedDigest: Buffer): boolean` —
  не строка или `''` → `false`; иначе `timingSafeEqual(sha256(provided), expectedDigest)` (длины всегда 32 байта, поэтому
  длина ключа не утекает и `timingSafeEqual` не бросает).
- `requireApiKey(expectedDigest: Buffer): onRequestHookHandler` — читает `request.headers['x-api-key']`, неуспех →
  `throw new UnauthorizedError()` (без challenge). Дайджест считается один раз в `buildApp`.
- `buildApp(deps)`: `createHttpApp({ logger })` + один инкапсулированный плагин, в котором `addHook('onRequest',
  requireApiKey(...))` и регистрируются все бизнес-маршруты (задачи 5–7). `/health` и 404 — вне плагина.

Тесты:
- api-key (unit, `it.each`): верный ключ → true; тот же длины с одним изменённым последним символом → false; короче на 1,
  длиннее на 1, ключ + `'x'`, 1000 символов, `''`, `undefined`, массив `[key]`, число → false без исключения;
  ключ в другом регистре → false.
- require-api-key (через `inject` к тестовому маршруту в плагине): верный → 200; заголовок `X-API-KEY` (имя без учёта
  регистра) → 200; без заголовка, пустой, неверный той же длины, неверный другой длины, повторный заголовок
  `[key, key]` (Node склеит в `'key, key'`) → 401 с полным телом из «Сводки», `www-authenticate` отсутствует,
  `ProblemDetails.parse` ✓; `/health` без ключа → 200; `/nope` без ключа → 404 `ROUTE_NOT_FOUND`.
- Лог: после 200 и 401 весь текст лога не содержит значение ключа; 401 залогирован на `info` с `reqId`;
  `logger.info({ req: { headers: { 'x-api-key': KEY } } })` даёт `'[Redacted]'` (шов с `@orders/logger`).
- config: нет `PRIVATE_API_KEY` → ошибка с именем; 31 символ ✗ / 32 ✓; ключ с пробелом в начале/конце/внутри ✗;
  `'ключ'×16` (32 байта, не ASCII) ✗; текст ошибки без значения; `PORT` по умолчанию 3001; нет `REDIS_URL` ✗;
  `.env.example` целиком принимается `loadConfig`; скрипты `start`/`dev` грузят `.env`.
- server (`startServiceProcess`): без `PRIVATE_API_KEY` → exit 1 и имя переменной в выводе; с ним `/health` 200;
  Redis на закрытом порту не мешает старту; SIGTERM → exit 0.

## Задача 5. private-api: товары и инвалидация кеша + шов с public-api

Файлы: `src/routes/products.ts`; тесты `test/products-routes.test.ts`, `test/catalog-cache-seam.test.ts`;
`apps/public-api/package.json` (`"exports": { "./app": "./src/app.ts" }`), `apps/private-api/package.json`
(devDependency `@orders/public-api: workspace:*`).

Контракты:
- `POST /products`: `parseRequest(CreateProductRequest, body)` → `createProduct` → **после** возврата (коммит)
  `invalidateProductList` → **201** `toProductDto`.
- `PATCH /products/:id/price`: `StrictIdParam` → `parseRequest(UpdateProductPriceRequest, body)` → `updateProductPrice`
  (возврат = коммит) → `invalidateProduct(id)` → 200. Инвалидация выполняется и при неизменной цене (дёшево, без ветки).
- Кеш-ошибки только логируются (warn), ответ не меняется. При 4xx инвалидации нет.

Тесты (`products-routes.test.ts`):
- POST 201: полное тело, `ProductDto.parse` ✓, строка БД равна телу; outbox пуст (createProduct событий не пишет).
- POST границы: name 1 ✓, 200 ✓, 201 ✗, `''` ✗; priceMinor 0 ✓, 2147483647 ✓, -1 ✗, 2147483648 ✗, 1.5 ✗, `"100"` ✗;
  без тела → 400; `text/plain` → 415; без ключа и с невалидным телом → 401. После каждого отказа товаров 0.
- PATCH 200: новая цена, `updatedAt` > прежнего, outbox ровно одно `product.price_changed`
  `{ productId, oldPriceMinor, newPriceMinor }`; та же цена → 200, `updatedAt` не изменился, событий 0;
  несуществующий `2147483647` → 404 `{ entity: "product" }`; `:id` `0`, `01`, `2147483648` → 400 путь `['id']`;
  `priceMinor` -1 → 400, товар не изменён.
- Инвалидация: перед запросом ключи списка и товара (и другого товара) заполнены через `cachedProductList`/`cachedProduct`;
  после POST 201 — нет ключа списка, ключи товаров целы; после PATCH 200 — нет ключа списка и товара, ключ другого
  товара цел, `generation` вырос; после 400/404 — все ключи и `generation` прежние.
- Redis недоступен → POST 201 / PATCH 200, БД изменена, warn `op: 'invalidate'` с `reqId`.
- **Конкурентно** PATCH цены 100 и 200 одного товара → оба 200; два события, `newPriceMinor` первого = `oldPriceMinor`
  второго; итоговая цена в БД = `newPriceMinor` последнего события; ключ товара отсутствует.

Тесты (`catalog-cache-seam.test.ts`, оба приложения на одной `orders_test` и Redis БД 15):
- public `GET /products` и `/products/:id` (кеш прогрет, второй GET — hit) → private PATCH цены → сразу public GET:
  оба ответа с новой ценой.
- private POST /products → сразу public `GET /products` содержит новый товар.
- Гонка end-to-end: невозможно детерминировать через HTTP — покрыта в задаче 2.

## Задача 6. Чтение заказов в private-api (+ business-logic без проверки владельца)

Файлы: `packages/business-logic/src/orders/{get-order-by-id, get-order-status-history-by-id}.ts`, `src/index.ts`,
тесты `packages/business-logic/test/...` (рядом с тестами `getOrder`); `apps/private-api/src/http/request-schemas.ts`,
`src/routes/orders.ts` (чтение); тест `test/read-orders-routes.test.ts`.

Контракты:
- `getOrderById(deps, { orderId }): Promise<Order>` — как `getOrder`, но фильтр только `o.id`; нет → `NotFoundError('order')`.
- `getOrderStatusHistoryById(deps, { orderId }): Promise<readonly StatusHistoryEntry[]>` — сортировка `(changed_at, id)`;
  нет заказа → `NotFoundError('order')`. Общая часть с `getOrder*` выносится, а не копируется; публичные `getOrder*`
  не меняются (их тесты зелёные).
- `StatusPageQuery = StrictPageQuery.extend({ status: OrderStatus })` — `status` обязателен, только строка, точный регистр.
- `GET /orders` → `listOrdersByStatus` → `toPageDto(page, toOrderDto)`; `GET /orders/:id` → `getOrderById`;
  `GET /orders/:id/history` → `getOrderStatusHistoryById` → `toStatusHistoryEntryDto`.

Тесты:
- business-logic: заказ любого пользователя возвращается полностью (позиции, `totalMinor` bigint-путь как у `getOrder`);
  несуществующий → `NotFoundError` с `entity: 'order'`; история двух пользователей не смешивается.
- `GET /orders`: заказы двух пользователей в одном статусе попадают оба, новейшие первыми; заказ в другом статусе — нет;
  0 заказов → `{ items: [], nextCursor: null }`; 3 заказа `limit=2` → 2 + курсор → 1 + `null`; `page(OrderDto).parse` ✓.
- query: без `status` → 400 путь `['status']`; `created`, `CANCELLED`, `''`, `?status=CREATED&status=SHIPPED` → 400;
  `limit` 100 ✓, 101/0/05/1e1 → 400; `cursor=zzz` → 400 `INVALID_CURSOR`; курсор из выборки `CREATED` с `status=SHIPPED`
  → 200 (курсор — позиция, не фильтр; фиксируем).
- `/orders/:id`: полное тело, цены на момент заказа (после `updateProductPrice` не меняются); 404 `{ entity: "order" }`;
  `0`, `2147483648` → 400.
- history: новый заказ → `[{ fromStatus: null, toStatus: "CREATED", changedAt }]`; 404; `z.array(OrderStatusHistoryEntryDto).parse` ✓.
- Все три без ключа → 401 (и при невалидном query).

## Задача 7. `POST /orders/:id/status`

Файлы: `src/routes/orders.ts` (смена статуса); тест `test/change-order-status-route.test.ts`.

Контракты: `StrictIdParam` → `parseRequest(ChangeOrderStatusRequest, body)` → `changeOrderStatus({ orderId, toStatus })`
→ 200 `toOrderDto`. Доменные ошибки — через классификатор http-kit (409 с `details: { from, to }` для перехода).
Кеш не трогается (заказы не кешируются).

Тесты:
- CREATED→CONFIRMED → 200 полное тело `OrderDto` со `status: "CONFIRMED"`; в БД статус, история `[null→CREATED,
  CREATED→CONFIRMED]`, одно событие `order.status_changed` `{ orderId, userId, fromStatus, toStatus }` (payload проходит
  `OrderStatusChangedPayload.parse`); затем CONFIRMED→SHIPPED → 200.
- Запрещённые (`it.each`): CREATED→SHIPPED, CREATED→CREATED, CONFIRMED→CREATED, SHIPPED→CONFIRMED, SHIPPED→SHIPPED →
  409 `INVALID_STATUS_TRANSITION`, `details: { from, to }` точно; статус, история и outbox без изменений.
- 404 `{ entity: "order" }` для несуществующего; `:id` невалидный → 400; тело: `toStatus` `confirmed`, `CANCELLED`,
  отсутствует, `null`, без тела → 400 путь `['toStatus']` (кроме «без тела»); без ключа + невалидное тело → 401.
  После каждого отказа БД без изменений.
- **Конкурентно** два CREATED→CONFIRMED → статусы `[200, 409]`; код 409 ∈ {`CONCURRENT_MODIFICATION`,
  `INVALID_STATUS_TRANSITION`} (зависит от того, прочитал ли проигравший статус до коммита; детерминированный
  `CONCURRENT_MODIFICATION` покрыт в business-logic); в БД ровно одна запись CREATED→CONFIRMED и одно событие.
- Шов: после 200 `GET /orders/:id/history` (задача 6) отдаёт новую запись; `GET /orders?status=CONFIRMED` содержит заказ.

---

## Решения, принятые мной (можно поправить)

1. DTO-мапперы (`product/order/page/status-history`) переезжают в http-kit, хотя в решении контроллера названы
   сервисными: они нужны обоим сервисам без изменений, копия нарушила бы DRY. Сервисными остаются JWT, auth-маршруты,
   `IdempotencyKeyHeader`, ключи конфигурации.
2. http-kit зависит от `@orders/business-logic` (таблица `DOMAIN_ERROR_STATUS` исчерпывающая по `DomainErrorCode`).
3. 401 private-api — без `WWW-Authenticate`: для API-ключа нет зарегистрированной схемы, а выдуманная клиентам-сервисам
   ничего не даёт (осознанное отступление от RFC 9110 §11.6.1). Тело 401 такое же, как в public-api.
4. Сравнение ключа — `timingSafeEqual` по SHA-256-дайджестам (одинаковая длина, не бросает, не раскрывает длину).
   `PRIVATE_API_KEY` — печатный ASCII ≥ 32 символов: строже, чем «≥ 32 байт после trim», и исключает ключ, который
   невозможно передать в заголовке.
5. Ключ проверяется `onRequest`-хуком инкапсулированного плагина: ни один бизнес-маршрут не может «забыть» проверку.
   `/health` и неизвестные маршруты — без ключа (пути не секрет, данные — да).
6. Гонка «старое из БД записано после инвалидации» закрыта счётчиком поколения + Lua-CAS (запись только при
   неизменном поколении); TTL 60 с — страховка от остальных случаев. Поколение одно на весь каталог: смена цены одного
   товара отменяет запись в кеш у всех читателей в полёте (лишний miss, не устаревшие данные).
7. Инвалидация — после коммита (`updateProductPrice`/`createProduct` вернули управление), в том же запросе; при
   неизменной цене тоже сбрасываем.
8. Redis: `enableOfflineQueue: false`, `maxRetriesPerRequest: 0`, `commandTimeout: 200` мс — при недоступном/зависшем
   Redis запрос ждёт не дольше ~200 мс и идёт в БД. Redis без персистентности (`--save ""`, AOF off), host-порт 6380.
9. `/products/:id` при невалидном id отвечает 400 до обращения к кешу; 404 не кешируется (негатив не храним).
10. private-api `GET /orders` требует `status` (это и есть сценарий `listOrdersByStatus`); полного списка без статуса нет.
11. Для чтения заказа в бэк-офисе добавлены `getOrderById` / `getOrderStatusHistoryById` в business-logic
    (существующие требуют `userId` и прячут чужие заказы).
12. Шов кеша проверяется end-to-end: private-api в тестах собирает настоящее приложение public-api
    (`@orders/public-api/app`, devDependency).
13. При остановке Redis-клиент закрывается `disconnect()` (без ожидания сервера), поэтому недоступный Redis не даёт exit 1.

## Не входит

- worker (outbox → обработка, подпроект 4); кеширование заказов; прогрев кеша; pub/sub-инвалидация между инстансами.
- Ротация/несколько API-ключей, роли бэк-офиса, аудит действий; удаление/переименование товаров.
- CORS, rate limiting, `Location` у 201, OpenAPI.
- Изменения contracts (если ревью найдёт несовместимость — стоп и вопрос пользователю).

### Принятые ограничения

- Падение процесса между коммитом и инвалидацией или недоступный Redis во время инвалидации → устаревшие данные
  каталога не дольше TTL (60 с) после восстановления.
- Потеря ключа `generation` (ручной `FLUSHDB`) сбрасывает и значения — безопасно; ручное удаление только `generation`
  может пропустить одну устаревшую запись читателя в полёте (не дольше TTL).
- Проверка `x-api-key` не защищает от перебора (rate limiting — вне объёма); ключ длиной ≥ 32 печатных символа.
