# public-api: каркас (app/server) и обработка ошибок — список задач

Статус: одобрено 2026-12-09, выполнено (задачи 1–5 + итоговая волна исправлений). Отличия от исходного
текста — в разделе «Изменения по ходу работы» в конце документа.
Порядок в каждой задаче: test-writer (тесты первыми) → code-writer → code-reviewer. Без коммитов.

## Цель

Создать `apps/public-api` с фабрикой приложения (`app.ts`) и точкой запуска (`server.ts`),
и единую обработку ошибок: вместо одной строки клиент получает problem+json со структурированными
данными, включая `requestId`. Маршруты заказов/JWT — НЕ в этом шаге.

## Формат ответа об ошибке

```json
{
  "type": "about:blank",
  "title": "Not Found",
  "status": 404,
  "code": "NOT_FOUND",
  "detail": "order not found",
  "instance": "/orders/42",
  "requestId": "0b6f…",
  "details": { "entity": "order" }
}
```

Content-Type: `application/problem+json`. Заголовок `x-request-id` есть в каждом ответе (успешном тоже).

---

## Задача 1. contracts: расширить `ProblemDetails`

- Добавить обязательное `requestId: string` (непустая строка).
- Добавить необязательное `details: Record<string, unknown>`.
- Тесты: валидный объект с `requestId`/`details`; без `requestId` — отказ; пустой `requestId` — отказ;
  `details` не объект (строка, массив, null) — отказ; старые поля и границы `status` 400..599 не сломаны.
- Обновить тест количества экспортов, если изменится.

## Задача 2. business-logic: `details` у доменных ошибок

- В `DomainError` — абстрактное `readonly details: Readonly<Record<string, unknown>>`.
- Заполнение по классам:
  | Ошибка | details |
  |---|---|
  | NotFoundError | `{ entity }` |
  | UnknownProductsError | `{ productIds }` |
  | InvalidStatusTransitionError | `{ from, to }` |
  | остальные 7 | `{}` |
- Сообщения (`message`) не меняются — существующие 275 тестов должны остаться зелёными.
- Тесты: на каждый класс — точные `code`, `details`, `message`, `name`, `instanceof DomainError`.

## Задача 3. Каркас `apps/public-api` + `requestId`

Файлы:
- `apps/public-api/package.json` (`@orders/public-api`, fastify 5.x последняя стабильная, зависимости
  `@orders/contracts`, `@orders/business-logic`, `@orders/database`, `@orders/logger`), `tsconfig.json`,
  `vitest.config.ts`.
- `src/app.ts` — `buildApp(deps: AppDeps): FastifyInstance`, порт не слушает; `deps` = prisma + logger.
- `src/request-id.ts` — генерация id.
- `src/routes/health.ts` — `GET /health` → `200 { status: "ok" }` (нужен, чтобы было что дёргать в тестах).

Правила `requestId`:
- Берём входящий `x-request-id`, если он 1..128 символов из `[A-Za-z0-9._-]`; иначе — новый UUID v4.
- Возвращаем в заголовке ответа `x-request-id`.
- Попадает в каждую строку лога запроса (`reqId`).

Тесты (через `app.inject`):
- без заголовка → UUID в ответе; два запроса → разные id;
- валидный входящий id → тот же id в ответе;
- невалидный (пробелы, перевод строки, 129 символов, пустой) → заменён на UUID;
- граница: ровно 128 символов принимается;
- лог содержит тот же `reqId` (лог пишется в destination-поток теста).

## Задача 4. Единый обработчик ошибок

Файлы: `src/errors/error-handler.ts`, `src/errors/domain-error-status.ts`.

Сопоставление кодов:
| code | HTTP |
|---|---|
| NOT_FOUND | 404 |
| UNKNOWN_PRODUCTS | 422 |
| IDEMPOTENCY_CONFLICT | 409 |
| INVALID_STATUS_TRANSITION | 409 |
| CONCURRENT_MODIFICATION | 409 |
| EMAIL_TAKEN | 409 |
| INVALID_CREDENTIALS | 401 |
| INVALID_REFRESH_TOKEN | 401 |
| REFRESH_TOKEN_REUSED | 401 |
| INVALID_CURSOR | 400 |
| ошибка валидации Zod | 400, `code: "VALIDATION_FAILED"`, `details.issues: [{ path, message }]` |
| неизвестный маршрут | 404, `code: "ROUTE_NOT_FOUND"` (setNotFoundHandler) |
| битый JSON / тело слишком большое | 400 / 413, `code: "BAD_REQUEST"` / `"PAYLOAD_TOO_LARGE"` |
| всё прочее | 500, `code: "INTERNAL"`, без `detail`/стека/сообщения |

- Таблица — исчерпывающая (`Record<DomainErrorCode, number>`, компилятор ловит пропуск нового кода).
- 4xx логируются на уровне `info`, 5xx — `error` со стеком; в обоих случаях с `reqId`.

Тесты (тестовые маршруты регистрируются в тесте, бросают нужную ошибку):
- каждый доменный код → свой статус, точное тело (включая `details`), `requestId` = заголовку;
- ответ проходит `ProblemDetails.parse` (шов с contracts);
- Content-Type `application/problem+json`;
- 500: тело не содержит текста исходной ошибки и стека; в логе — есть, с тем же `reqId`;
- брошено не-Error (строка, объект) → 500, приложение не падает;
- неизвестный маршрут, битый JSON, слишком большое тело.

## Задача 5. `server.ts`: запуск и остановка

- Чтение env через Zod: `PORT` (1..65535, по умолчанию 3000), `HOST` (по умолчанию `0.0.0.0`),
  `DATABASE_URL` (обязателен), `LOG_LEVEL`. Невалидный env → понятная ошибка и exit code 1.
- SIGTERM/SIGINT → `app.close()` → отключение prisma → exit 0.
- Скрипты `dev`/`start` в package.json, `pnpm test` в корне запускает и этот пакет.
- Тесты: разбор env (границы порта 0/1/65535/65536, нечисловой, отсутствует `DATABASE_URL`);
  запуск реального процесса на свободном порту → `/health` 200 → SIGTERM → процесс завершился с кодом 0.

---

## Не входит в этот шаг

- маршруты auth/products/orders, JWT, refresh-токены;
- P2003 → 401 при выдаче токена, ужесточение `PageQuery` (`?limit=0x10`) — придут вместе с маршрутами;
- private-api, cache, worker.

## Решения, принятые мной (можно поправить)

1. `requestId` от клиента принимаем, но только безопасного формата — иначе генерируем свой.
2. `UNKNOWN_PRODUCTS` → 422 (запрос корректный по форме, но ссылается на несуществующее).
3. Все ошибки токенов → 401 без различия причин в `title`, различаются только `code`.
4. `type` = `about:blank` (без собственного каталога ссылок на типы ошибок).

---

## Изменения по ходу работы (решения ревью, имеют приоритет над текстом выше)

1. **Ошибки Fastify 4xx сохраняют статус.** Вместо «всё прочее → 500»: ошибка с `code`, начинающимся на
   `FST_`, и `statusCode` 400..499 отдаётся с этим статусом; `code` = фраза статуса в UPPER_SNAKE
   (400 `BAD_REQUEST`, 413 `PAYLOAD_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`), `detail` = сообщение Fastify,
   лог `info`. Любая другая ошибка с `statusCode` (чужие библиотеки) — 500 `INTERNAL` без `detail`
   (защита от утечки внутренних сообщений).
2. **Сбой внутри обработчика ошибок** (несериализуемые `details`, бросающий геттер) → статичный ответ
   500 `INTERNAL` problem+json с `requestId`, обе ошибки в лог `error`.
3. **Файлы задачи 4:** дополнительно `src/errors/classify-error.ts` (классификация) и `src/errors/problem.ts`
   (сборка и отправка тела).
4. **`SHUTDOWN_TIMEOUT_MS`** (1..600000, по умолчанию 10000): если остановка не уложилась — лог `error`,
   exit 1. Второй сигнал во время остановки — принудительный exit 1. Логика вынесена в `src/shutdown.ts`.
   Сбой `app.close()` или `prisma.$disconnect()` логируется, exit 1. Ошибка `listen` (порт занят) — лог, exit 1.
5. **`.env.example`** в `apps/public-api`, скрипты `start`/`dev` используют `node --env-file-if-exists=.env`.
6. **`erasableSyntaxOnly`** включён в `tsconfig.base.json`: Node 26 запускает `.ts` без сборки только без
   parameter properties/enum/namespace. Parameter properties в `business-logic/src/errors.ts` переписаны.
7. `LOG_LEVELS` экспортируется из `@orders/logger` и переиспользуется в конфиге.

## Отложено на шаг с маршрутами

- **ZodError из внутренних данных** сейчас тоже превращается в 400 `VALIDATION_FAILED`. Нужно ввести
  `RequestValidationError` (бросается только при разборе запроса) и отображать в 400 только её.
- `onSend`-хуки не должны бросать: ошибка в них уходит в стандартный обработчик Fastify мимо нашего.
- `AppDeps.prisma` пока не используется — маршруты должны брать клиент из `deps`, а не из модуля.
- Ошибки валидации JSON-схемы Fastify дают `BAD_REQUEST`, Zod — `VALIDATION_FAILED`: вся валидация
  маршрутов должна идти через Zod.
