# OpenAPI (Swagger) для public-api и private-api: план, редакция 2

Статус: редакция 3. Ревью первой редакции дало вердикт PLAN OK WITH CHANGES, правки внесены. Решения пользователя приняты, они собраны в конце документа.

## Цель
- Для каждого API свой документ OpenAPI 3.1 и интерактивный UI.
- Схемы в документе берутся из **тех же экземпляров Zod**, которые роуты передают в `parseRequest`. Документ только описывает API и ничего не валидирует.
- Тесты падают, если документ разошёлся с реальным поведением: появился новый роут, изменился статус, тело или заголовок.

## Факты (проверены в коде и скриптами ревью)
- Валидация. Роуты не задают Fastify `schema`, каждый обработчик сам вызывает `parseRequest(Schema, request.*)`.
- Источники request-схем:
  - **из core**: `StrictIdParam`, `StrictPageQuery` (`platform/http/request/request-schemas/`; regex → `transform(Number)` → pipe);
  - **из apps**: `IdempotencyKeyHeader` (public), `StatusPageQuery` (private);
  - **из контрактов**: `CreateOrderRequest`, auth-запросы, DTO ответов.

  Схемы контрактов `IdParam`/`PageQuery` с `z.coerce` роуты не используют, в документ они не попадают.
- Аутентификация:
  - public-api: Bearer, только на `/orders*`; `/auth/*` и `/products*` открыты. Ответ 401 содержит `WWW-Authenticate: Bearer`.
  - private-api: `x-api-key` header, an `onRequest` hook on the whole scope; a 401 carries `WWW-Authenticate: ApiKey header="x-api-key"`.
- `POST /orders`:
  - заголовок `Idempotency-Key` обязателен;
  - 201 — заказ создан, 200 — повтор с тем же ключом, 409 `IDEMPOTENCY_CONFLICT`.
- Ошибки отдаются как problem+json (`ProblemDetails`). Коды берутся из `domain-error-status` и `VALIDATION_FAILED`, `BAD_REQUEST`, `UNSUPPORTED_MEDIA_TYPE`, `PAYLOAD_TOO_LARGE`, `INVALID_CURSOR`, `INTERNAL`.
- `x-request-id` приходит в запросе и возвращается в ответе (`REQUEST_ID_HEADER`).

## Решение: вариант B, документ строится из схем, валидация не меняется

**Вариант A** — `fastify-type-provider-zod` и Fastify `schema`. Отклонён по двум причинам:
1. Fastify проверяет `schema` в preValidation, раньше, чем обработчик вызывает `authenticate`. Запрос без токена с плохим телом начнёт получать 400 вместо 401.
2. Включится fast-json-stringify для ответов.

**Вариант B.** `z.toJSONSchema()` встроен в Zod 4 и генерирует JSON Schema 2020-12, то есть диалект OpenAPI 3.1. Но это **конвертация с потерями**, её берёт на себя фаза O1 (ниже).

## Что известно про `z.toJSONSchema` (проверено ревью на Zod 4.6.7)
- В режиме `io: 'input'` пропадают ограничения после `pipe`/`transform`:
  - `Email`: остаётся только `string`;
  - `IdempotencyKeyHeader`: пропадают `max 200` и pattern;
  - `limit`: пропадают `max 100` и `default 20`;
  - `id`: пропадает граница int4.

  Решение: явная `.meta({ format, maximum, default, description })` на этих схемах, плюс тест, который фиксирует **точный** JSON каждой request-схемы.
- При генерации через registry у каждого компонента появляются `$schema` и `$id: "#/components/schemas/X"`. Это невалидно, генератор их вырезает.
- Одинаковый `meta.id` у двух разных схем не даёт ошибки. Генератор сам падает, если один id соответствует двум разным JSON. Если input и output у схемы различаются, это две разные схемы: `X` и `XInput`.
- Объекты path, query и header разворачиваются в отдельные `parameters`.
- `z.int()` даёт границы ±2^53, а каждый `IsoDateTime` повторяет regex длиной около 300 символов. Через `override` regex убирается, если задан `format: date-time`.

## Схемы

### 1. Один источник: одни и те же Zod-схемы валидируют запрос и описывают документ
```
              @orders/contracts            core request-schemas         apps request-schemas
              CreateOrderRequest, DTO      StrictIdParam, PageQuery     IdempotencyKeyHeader
                      │                            │                            │
                      └──────────────┬─────────────┴──────────────┬─────────────┘
                                     │  тот же экземпляр          │
                     ┌───────────────▼──────────┐   ┌─────────────▼───────────────┐
                     │ routes/orders/index.ts   │   │ routes/operations/index.ts  │
                     │ parseRequest(Schema, …)  │   │ { path, params: Schema, … } │
                     │   = валидация (как было) │   │   = описание (новое)        │
                     └──────────────────────────┘   └─────────────┬───────────────┘
                                                                  │
                                              buildOpenApiDocument(info, operations)
                                                                  │
                                                       OpenAPI 3.1 документ
```

### 2. Как строится документ (O1, `platform/http/openapi/build-document`)
```
 OperationSpec ─┬─ params / query / headers ── z.toJSONSchema(io:'input') ── разложить на parameters[]
                ├─ body ───────────────────── z.toJSONSchema(io:'input') ── requestBody
                └─ responses[status].schema ── z.toJSONSchema(io:'output') ─ responses['200'].content
                                    │
                  схема с .meta({id}) ──► components.schemas[id]  +  { $ref: '#/components/schemas/id' }
                                    │
                  чистка: убрать $schema, $id, $defs │ проверки: id → одна форма JSON,
                                                     │ operationId уникален, {param} в пути = ключи params
```

### 3. Что видит клиент
```
  public-api                                   private-api
  ┌────────────────────────────┐               ┌──────────────────────────────────┐
  │ GET /docs         Swagger UI│               │ GET /openapi.json  ← x-api-key   │
  │ GET /openapi.json  открыт   │               │ (UI нет: браузер не шлёт ключ)   │
  └────────────────────────────┘               └──────────────────────────────────┘
  apps/public-api/openapi.json  ←─ pnpm openapi:update ─→  apps/private-api/openapi.json
                (закоммичены: любое изменение API видно в diff PR)
```

### 4. Почему документ не может соврать: проверки в тестах
```
                      ┌──────────── существующие ~490 тестов роутов ────────────┐
  app.inject(...)  ──►│ роут ── onSend guard ──► статус есть в документе?        │
                      │                          тело проходит JSON Schema       │
                      │                          из документа (лишнее поле = ✗)? │
                      │                          content-type совпадает?         │
                      │                          2xx → запрос прошёл документ?   │
                      └───────── нарушения копятся → afterEach: список пуст ─────┘

  onRoute: все роуты приложения  ══  operations      (новый роут без описания = ✗)
  @readme/openapi-parser: документ валиден OpenAPI 3.1
  openapi.json в git  ══  сгенерированный  ══  отдаваемый /openapi.json
  examples из .meta проходят свою схему
```

### 5. Где что лежит
```
packages/core/src/platform/http/
├── types.ts                         OperationSpec, ResponseSpec, ApiDocumentInfo
└── openapi/
    ├── build-document/              index.ts + index.test.ts + tests/{components,guards}.test.ts
    ├── problem-responses/           problem+json ответы по статусам и кодам
    └── docs-routes/                 /openapi.json (+ Swagger UI по опции)
apps/<api>/src/
├── routes/operations/               описание операций этого API
└── testing/openapi-guard/           attachOpenApiGuard(app, document)
apps/<api>/openapi.json              закоммиченный документ
```

## Зависимости (версии проверены `npm view`, ставятся только с согласия)
| Пакет | Версия | Тип модуля | Зачем |
|---|---|---|---|
| `@fastify/swagger` | 9.10.0 | CJS | режим `static`: отдаёт наш готовый документ, роуты не трогает |
| `@fastify/swagger-ui` | 6.1.5 | CJS | Swagger UI (выбор пользователя) |
| `@hyperjump/json-schema` (dev) | 1.18.1 | ESM, диалект `openapi-3-1` | guard ответов проверяет тело по JSON Schema из документа |
| `@readme/openapi-parser` (dev) | 12.0.0 | ESM | структурная валидность документа |
| `@redocly/cli` (dev, по желанию) | 2.91.0 | ESM | lint лучших практик |

## Архитектура (по `code-structure`: каждый юнит — папка с `index.ts` и `index.test.ts`)
```
packages/core/src/platform/http/
  openapi/build-document/       операции → OpenAPI 3.1: toJSONSchema, $defs → components, вырезание $schema/$id, параметры, проверка конфликтов id
  openapi/problem-responses/    стандартные problem+json-ответы и коды по статусу
  openapi/docs-routes/          плагин: JSON-роут всегда, Swagger UI по опции (public да, private нет)
  types.ts                      OperationSpec, ResponseSpec, ApiDocumentInfo (по typescript-rules: types.ts первого уровня)
apps/<api>/src/routes/
  operations/                   описание операций API: те же экземпляры схем, что в parseRequest
apps/<api>/src/testing/
  openapi-guard/                attachOpenApiGuard(app, document) для тестов
```
- `platform` не импортирует модули. Всё экспортируется только из `@orders/core/http`; `index.ts` и `process.ts` по-прежнему не тянут Fastify.
- `code-structure` обновляется в той же фазе, где появляются папки.

## Гарантии, что документ не врёт
1. **Покрытие.** Хук `onRoute` собирает роуты приложения, и они должны совпасть с `operations` один к одному. Исключения: `HEAD`, который Fastify генерирует сам, `/health` (если он не документируется) и префикс UI.
2. **Валидность.** Документ проходит `@readme/openapi-parser`, по желанию ещё Redocly lint.
3. **Ответы.** Guard в каждом тестовом приложении проверяет все ответы существующих тестов роутов:
   - статус есть в документе для этой операции;
   - тело проходит **JSON Schema из документа**, а не Zod: Zod `z.object` молча выбрасывает лишние поля, а `additionalProperties:false` в output-схеме их ловит;
   - media type совпадает, параметры (`; charset=utf-8`) не сравниваются;
   - у 204 тела нет;
   - для 404 и ошибок фреймворка, где `routeOptions.url` не задан, проверяется только `ProblemDetails`.

   Нарушения складываются в список модуля в `testing/`, и общий `afterEach` из `setupFiles` проверяет, что он пуст. Бросать исключение прямо в `onSend` нельзя: Fastify заменит ответ на 500 и тест упадёт с непонятной ошибкой.
4. **Запросы.** Если ответ 2xx, сам запрос обязан проходить документированные параметры, заголовки и тело. Так ловится роут, который принимает недокументированный ввод.
5. **Тесты, которые обходят `build-test-app`.**
   - `seams/catalog-cache` и `auth/require-api-key` подключают guard через `attachOpenApiGuard`.
   - `server.test.ts` запускает процессы и guard не получает. Это фиксируется в плане как сознательное исключение.
6. **Примеры.** Каждый `examples` из `meta` прогоняется через свою схему.
7. **Изменения документа видны в PR.** Нужно решение пользователя (раздел ниже): скилл `real-tests` запрещает snapshot-файлы.
   Решение: файл `apps/<api>/openapi.json` коммитится (исключение из правила `real-tests` для этого файла одобрено пользователем). `pnpm openapi:update` перегенерирует его, тест сравнивает файл со сгенерированным документом и отдаваемым `/openapi.json`; при расхождении тест подсказывает запустить скрипт.

## Профессиональная часть документа
- `info.version`, `servers: [{url:'/'}]`, теги `auth` / `products` / `orders`.
- Уникальный `operationId` вида глагол+сущность: `createOrder`, `listUserOrders`, `getOrderStatusHistory`.
- Security на уровне операций:
  - public: глобально `bearerAuth`, `security: []` на `/auth/*` и `/products*`;
  - private: `apiKeyAuth` (`x-api-key`).
- У ошибок указан не только статус, но и `code` (enum или примеры). `VALIDATION_FAILED` описан вместе с формой `details.issues`. У каждой операции есть 500, у операций с телом — 400/413/415, у bearer-операций — заголовок `WWW-Authenticate`.
- `Idempotency-Key`: описание, ответы 201 и 200 с `OrderDto`, ответ 409.
- Пагинация: `cursor` — непрозрачный base64url; на последней странице `nextCursor: null`; при плохом курсоре 400 `INVALID_CURSOR`.
- `x-request-id` описан как общий параметр запроса и заголовок ответа.
- Не делаем, это лишнее: rate limits и deprecation (их нет в коде), генерацию клиента (фронт использует контракты), AsyncAPI (отдельный план, если понадобится).

## Фазы (каждая: тесты → код → `code-reviewer` → исправления → коммит)
| # | Что |
|---|---|
| O0 | Решения пользователя и установка зависимостей |
| O1 | `platform/http/openapi/build-document` и `problem-responses`, типы. Точные JSON-снимки в тестах (inline `toEqual`), проверка конфликтов id, параметры, валидность |
| O1 ✅ | Сделано: генератор, problem-responses, guards (id у объекта параметров, дубль method+path, рекурсия без id, поля `$id`/`$defs`, date-time без regex). Ревью APPROVE. |
| O2 ✅ | Сделано: `.meta` (id, description, examples) на схемах контрактов, которые используют роуты; `OrderPageDto`; `limit`/`id` с `x-minimum`/`x-maximum`/`x-default` (Zod выбрасывает `default` и `examples` из input JSON трансформа); `openApiSchemaGaps`, `openApiExampleFailures`. |
| O2 | `.meta` на реально используемых схемах: core request-schemas, app request-schemas, контракты запросов и ответов. Тест: у каждой схемы в документе есть id и description, примеры валидны |
| O3 | public-api: `routes/operations` + тест покрытия + guard ответов и запросов + `code-structure` |
| O3 ✅ | Сделано, см. «Заметки по ходу». |
| O4 | private-api: то же самое |
| O4 ✅ | Сделано: `routes/operations` private-api (`/ready` открыт, остальное под `apiKeyAuth`, 401 с `WWW-Authenticate: ApiKey header="x-api-key"`), покрытие, guard в `buildTestApp` и в `auth/require-api-key` (тестовые `/guarded` в `testRoutes`). |
| O5 | `docs-routes`: в public-api Swagger UI на `/docs` и JSON на `/openapi.json`; в private-api только `/openapi.json` под `x-api-key` |
| O5 ✅ | Done: `platform/http/openapi/docs-routes` (`/openapi.json` always, Swagger UI on `/docs` with `ui`, CSP with same-origin scripts and connections only) and `openapi/document-file`. public-api serves both openly; private-api serves only `/openapi.json` inside the x-api-key scope. `apps/<api>/openapi.json` committed, `pnpm openapi:update`, a test keeps it equal to the generated and the served document. Images built and run read-only: `/docs` renders in a browser with no console errors. |
| O6 | README и правило «новый роут = новая операция» в `code-structure` |
| O6 ✅ | Done: README section "API documentation (OpenAPI)" and the rule "new route = new operation"; where the docs are served in both apps' how-it-works; the rule in `code-structure`. |

## Решения пользователя (2026-12-12)
1. Вариант B: документ строится из схем, валидация не меняется. Пользователь не возражал, выбор по рекомендации.
2. UI: **Swagger UI** (`@fastify/swagger` в режиме `static` + `@fastify/swagger-ui`).
3. Доступ:
   - public-api: `/docs` и `/openapi.json` открыты;
   - private-api: **только JSON** на `/openapi.json`, под тем же хуком `x-api-key`, UI нет.
4. **`openapi.json` коммитится**, к нему скрипт `pnpm openapi:update` и тест, что файл актуален.
5. Решения по умолчанию, пользователь может изменить:
   - `id` и `limit` описываются как на проводе: строка с pattern, а в `description` и `x-`-полях указаны числовые границы и default;
   - `info.version` берётся из `package.json` приложения;
   - `/health` не документируется: это инфраструктура, в тесте покрытия он в исключениях;
   - Redocly lint не подключаем, хватает `@readme/openapi-parser` и наших guard-тестов.

## Заметки по ходу
- O2: у `format: date-time` больше нет regex, и вместе с ним пропало ограничение «только Z». Поэтому `IsoDateTime` получает description «UTC, ends in Z». Guard ответов в O3 не может полагаться на `format`, чтобы поймать время со смещением.
- O3, решения:
  - `/ready` документируется (200/503 `ReadinessResponse`, `security: []`): это проба с контрактом. `/health` не документируется, в исключениях покрытия и guard.
  - `x-request-id`: необязательный заголовок запроса и обязательный заголовок каждого ответа (`withRequestId`). Объект заголовков операции новый, но его поля — те же экземпляры, что в `parseRequest`.
  - 503 `SERVICE_UNAVAILABLE` с обязательным `Retry-After` у каждой операции, которая ходит в БД (`serverProblemResponses`); 401 bearer-операций с обязательным `WWW-Authenticate`.
  - Guard нашёл расхождение: у `password` в input JSON был `maxLength: 128`, а граница считается после NFC. Теперь пароль — pipe, границы в `x-minLength`/`x-maxLength`.
  - Guard ловит и неописанные query-параметры у 2xx. Заголовки не проверяются: клиенты и прокси шлют много лишних.
  - Тесты, которые регистрируют свои роуты (`/__test/*`), передают их в `buildTestApp({ testRoutes })`.
  - Ошибки фреймворка (`frameworkErrors`: битый URL → 400 `BAD_REQUEST`, параметр длиннее `maxParamLength` → 414 `URI_TOO_LONG`) отвечают до хуков, guard их не видит. Их коды описаны в `PATH_PARAMETER_PROBLEMS` и закреплены тестом `problem-responses/tests/framework-errors` на реальном приложении.
  - Сознательные исключения guard: `server.test.ts` (процессы); в `seams/catalog-cache` public-приложение строится через `buildApp` пакета `@orders/public-api/app`, его документ этому пакету не экспортирован, guard стоит только на private-приложении.
- O4, решения:
  - private-api: `/ready` открыт (`security: []`), остальное под `apiKeyAuth`; 401 с обязательным `WWW-Authenticate: ApiKey header="x-api-key"` (тест сверяет со спецификационным литералом `EXPECTED_API_KEY_CHALLENGE`).
  - `auth/require-api-key` подключает guard, его тестовые `/guarded` переданы как `testRoutes`; `/ready` и 404 там проверяются по документу.
  - Done after O4: problem codes are typed. `ProblemCodesByStatus` takes only `PROBLEM_CODE` values, so a typo in an operation fails tsc.
- Review follow-ups after O4 (decisions):
  - Routes are collected by an `onRoute` hook that `createHttpApp` installs before any route (`AppDeps.onRoute`, `buildTestApp().routes`). The coverage test and the 401/503 sweeps therefore also see routes added directly on the root.
  - The guard also flags:
    - undocumented response headers; the only headers allowed without documentation are `TRANSPORT_HEADERS` (`connection`, `content-type`), taken from a `createHttpApp` app, and `content-type` only beside documented content;
    - a problem without `code`;
    - a 2xx that accepted no required body.
  - The guard refuses:
    - an `undocumentedRoutes` entry that is documented;
    - a test route outside `/__test`.
  - Test-only routes live under `/__test` (private `/guarded` became `/__test/guarded`).
  - `serverProblemResponses` refuses caller 500/503 codes or headers; `withRequestId` refuses an operation that declares `x-request-id`.
- O5, decisions:
  - `@fastify/swagger` types a static document as mutable OpenAPI 3.0, so it gets a stub, and the UI's `/docs/json` returns our document via `transformSpecification`. `/openapi.json` is our own route.
  - The routes `docsRoutes` registers are pinned against a real app in `docsRouteKeys`. They are left out of the document and out of the 503 sweep (they never touch the database). In the private API they are inside the key sweep.
  - Docker: no Dockerfile change needed. `@fastify/swagger` and `@fastify/swagger-ui` are production dependencies of `@orders/core`, and each app's `package.json` is in the image at the path `packageVersion` reads. Checked:
    - both images built and run with `--read-only --cap-drop ALL`;
    - `/openapi.json` served equals the committed file;
    - private-api answers 401 without the key and 200 with it;
    - `/docs` renders in a browser with no CSP errors.
