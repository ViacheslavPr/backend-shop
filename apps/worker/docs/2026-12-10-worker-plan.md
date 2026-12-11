# worker (обработчик outbox) — список задач (подпроект 4)

Статус: черновик на согласование 2026-12-10.
Порядок в каждой задаче: test-writer (тесты первыми, падают по правильной причине) → code-writer → code-reviewer.
Без коммитов. После изменения кода — `graphify update .`. `docker compose up -d` запускает контроллер (никогда `down -v`).

## Цель

1. `apps/worker` — отдельный процесс без HTTP-сервера и порта: опрашивает `outbox_events`, забирает пачку
   `FOR UPDATE SKIP LOCKED`, обрабатывает события по порядку `(occurred_at, id)` и отмечает результат.
2. Обработчики: `product.price_changed` → сброс ключей товара и списка в Redis; `order.created` /
   `order.status_changed` → структурированный лог-«уведомление» (без PII). Доставка at-least-once, обработчики идемпотентны.
3. Сбой события (невалидный конверт, неизвестная версия, недоступный Redis) → `attempts + 1`, `last_error`, повтор на
   следующей пачке; после `MAX_ATTEMPTS` событие «мёртвое» (остаётся необработанным, одна строка `error` в логе).
   Сбой самого цикла (Postgres недоступен) логируется, цикл продолжается. Процесс не падает ни от одного события.
4. Корректная остановка по SIGTERM/SIGINT: новая пачка не начинается, текущая дорабатывает (не дольше
   `SHUTDOWN_TIMEOUT_MS`), затем Redis и Prisma отключаются, exit 0.

## Общие ограничения (для всех задач)

- Спецификация: `packages/business-logic/docs/2026-12-09-core-design.md` (§1 роли, §4 подход A, §5 `outbox_events`, §7 события);
  образец оформления и правил — `apps/private-api/docs/2026-12-09-private-api-cache-plan.md` (его «Решения» и
  «Принятые ограничения» действуют и здесь).
- Правила: скиллы `project-conventions`, `clean-code`, `typescript-rules`, `real-tests`.
- Ограничения тестов (`.superpowers/sdd/2026-12-09-private-api-cache/constraints.md`): только БД `orders_test`
  (`prepareTestDatabase` в `globalSetup`, `truncateAll()` в `beforeEach`) и только Redis БД **15**
  (`prepareTestRedis` в `globalSetup`, `flushTestRedis` в `beforeEach`). Запрещены `prisma migrate reset`, `db:reset:test`,
  `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`, `docker compose down -v`, любые коммиты. Один тест-раннер за раз
  (общие `orders_test` и Redis 15); `fileParallelism: false`.
- Node 26 (strip-types, `erasableSyntaxOnly`): никаких `enum`/`namespace`/parameter properties. Каждая команда в shell
  начинается с `export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 26 >/dev/null;`.
- Версии: новых внешних зависимостей нет. В `apps/worker/package.json` точные версии, как в private-api: `ioredis` 6.1.1,
  `zod` 4.6.7, `typescript` 7.0.2, `vitest` 5.1.2, `@types/node` 26.6.11 (без `^`). API Prisma (`$transaction` с
  `timeout`/`maxWait`, типы `$queryRaw` для `jsonb`/`timestamptz`) и сообщения ошибок ioredis сверить с Context7 перед
  использованием.
- Моков Prisma/Redis/логгера нет: реальная `orders_test`, реальный Redis 15, лог — через `createLogSink()` из
  `@orders/http-kit/testing`. «Недоступен» = клиент на закрытый порт из `freePort()`. В тестах — полные снимки строк
  `outbox_events` (`toEqual` на все 8 колонок, времена — `expect.any(Date)` / сравнение с границами), после каждого
  отказа перечитать БД и убедиться, что не изменилось ничего лишнего.
- События в тестах создаются сценариями business-logic (`createOrder`, `changeOrderStatus`, `updateProductPrice`) —
  так проверяется шов «что пишет business-logic» ↔ «что читает worker». Прямой `testPrisma.outboxEvent.create` — только
  для невалидных строк и для явного `occurred_at`/`id` (порядок).
- SQL выборки/отметок outbox — только в `apps/worker` (business-logic не меняется).
- Корневой `pnpm test` остаётся зелёным после каждой задачи; `@orders/worker` получает скрипты `test` и `tsc`.

## Фокус ревью (для code-reviewer в каждой задаче)

- **Ни одно событие не теряется и не обрабатывается дважды одной пачкой**: claim и отметки — в одной транзакции;
  при откате транзакции (падение БД, таймаут остановки) все события пачки остаются как были (`attempts` не растёт).
- **Цикл не падает**: каждый `await` внутри тика либо внутри `try/catch` верхнего уровня, либо внутри обработки одного
  события; неотловленных отказов промисов нет; таймер — цепочка `setTimeout`, а не `setInterval` (тики не перекрываются).
- **Нет горячего цикла**: немедленная следующая пачка — только если пачка была полной **и** без сбоев.
- **Нет утечек в логи и `last_error`**: без email/имён/паролей, без `DATABASE_URL`, без `command/args` ioredis,
  без значений из payload в сообщениях Zod; `last_error` ≤ 500 символов.
- Тесты: детерминированность (никаких «подождать 2 секунды и надеяться»; ожидание — опрос условия с дедлайном),
  проверка состояния после отказа, полные снимки строк.

## Сводка поведения worker

| Ситуация | Результат в `outbox_events` | Лог |
|---|---|---|
| Обработчик успешен | `processed_at = clock_timestamp()`, `attempts`/`last_error` без изменений | `debug` `outbox event processed` |
| Невалидный конверт / payload, неподдерживаемая версия | `attempts + 1`, `last_error` | `warn` `outbox event failed` |
| Redis недоступен при `product.price_changed` | `attempts + 1`, `last_error` | `warn` `outbox event failed` |
| Сбой, после которого `attempts = MAX_ATTEMPTS` | `attempts = MAX_ATTEMPTS`, `last_error`; больше не выбирается | один раз `error` `outbox event dead` |
| Ошибка БД в тике (Postgres недоступен, таймаут транзакции) | откат: строки пачки без изменений | `error` `outbox batch failed`, следующий тик через интервал |
| Пачка полная и без сбоев | — | следующая пачка сразу (drain) |

Поля лога события: `eventId`, `type`, `version`, `attempts` (новое значение), `lastError` (строка из `describeFailure`).
Сбой тика логируется как `{ error: describeFailure(err) }` — без стека, `DATABASE_URL` и `command/args` ioredis.

---

## Задача 1. `@orders/http-kit`: общая часть конфига без PORT/HOST, точка входа без Fastify, `entry` у `startServiceProcess`

Файлы: `packages/http-kit/src/config/env-schemas.ts`, новый `src/process.ts`, `package.json` (`exports["./process"]`),
`src/index.ts`, `src/testing/service-process.ts`; тесты `test/config.test.ts`, `test/testing-helpers.test.ts`,
новый фикстурный процесс `test/fixtures/service/src/main.ts`.

Контракты:
- `processEnvShape(): ProcessEnvShape` — `DATABASE_URL`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS` (те же схемы и значения по
  умолчанию, что сейчас). `baseEnvShape(defaultPort)` = `{ ...processEnvShape(), PORT, HOST }` — поведение байт-в-байт
  прежнее. `ProcessConfig` = `{ databaseUrl, logLevel?, shutdownTimeoutMs }`; `BaseConfig extends ProcessConfig` + `{ port, host }`.
- `@orders/http-kit/process` (`src/process.ts`) реэкспортирует только то, что не загружает Fastify в рантайме:
  `ConfigError`, `parseEnv`, `boundedIntegerSchema`, `processEnvShape`, `ProcessConfig`, `loadConfigOrExit`,
  `handleShutdownSignals`, `createShutdownHandler`, `buildShutdownDeps`, `ShutdownDeps`. Все импорты `fastify` в
  транзитивных файлах — только `import type` (стираются strip-types).
- `ServiceProcessOptions.entry?: string` — путь скрипта относительно `cwd`, по умолчанию `'src/server.ts'`
  (существующие вызовы не меняются).

Шаги (test-first):
1. config.test: `processEnvShape()` с одним `DATABASE_URL` → `{ DATABASE_URL, LOG_LEVEL: undefined, SHUTDOWN_TIMEOUT_MS: 10000 }`
   (полное `toEqual`, ключей `PORT`/`HOST` нет); `PORT: 'abc'` в env игнорируется (лишние переменные не валидируются);
   `SHUTDOWN_TIMEOUT_MS` границы 1 ✓ / 600000 ✓ / 0 ✗ / 600001 ✗ (через `parseEnv(z.object(processEnvShape()))`).
   Все прежние тесты `baseEnvShape` зелёные без правок.
2. testing-helpers: `startServiceProcess({ cwd: FIXTURE_DIR, env: {}, entry: 'src/main.ts' })` запускает именно
   `main.ts` (фикстура печатает `fixture main` и выходит 0) → `exited` `{ code: 0, signal: null }`, вывод содержит маркер;
   без `entry` — прежний тест на `src/server.ts` зелёный.
3. Реализация; проверка, что `process.ts` не тянет Fastify (команда ниже — пустой вывод).

Проверка:
```
pnpm --filter @orders/http-kit test && pnpm --filter @orders/http-kit tsc
pnpm --filter @orders/public-api tsc && pnpm --filter @orders/private-api tsc
grep -rnE "^import [^t].*from 'fastify'" packages/http-kit/src/config packages/http-kit/src/server packages/http-kit/src/process.ts
```

## Задача 2. `@orders/cache`: инвалидация, сообщающая об отказе

Файлы: `packages/cache/src/invalidate.ts`, `src/catalog-cache.ts`, `src/index.ts`; тесты `test/invalidate.test.ts`.

Контракты (выбран вариант «бросающая функция», см. «Решения» п.5):
- `invalidateOrThrow(redis: Redis, keys: readonly string[]): Promise<void>` — та же операция (`MULTI SET generation
  <uuid>; DEL ...keys; EXEC`, проверка ошибок в результатах `exec`), ошибка пробрасывается; пустой список — no-op.
- `invalidate(deps, keys)` = `try { await invalidateOrThrow(deps.redis, keys) } catch → warn(...)` — поведение и лог
  прежние (существующие вызовы в public-api/private-api не меняются).
- `invalidateProductOrThrow(redis: Redis, productId: number): Promise<void>` — ключи товара и списка; `invalidateProduct`
  использует тот же список ключей (`productCacheKeys(productId)`, не экспортируется наружу пакета без нужды).

Шаги (test-first):
1. `invalidateOrThrow`: ключи удалены, токен поколения заменён, ключ другого товара цел (containment); пустой список →
   поколение и ключи не тронуты.
2. Redis недоступен (клиент на закрытый порт) → промис **отклоняется** ошибкой ioredis (точное сообщение зафиксировать по
   Context7/первому прогону), ни одного `warn` не записано (функция не логирует сама).
3. `invalidateProductOrThrow(redis, 7)` удаляет `orders:v1:products:7` и `orders:v1:products:list`, `…:8` цел.
4. Все прежние тесты `invalidate`/`invalidateProduct`/`invalidateProductList` (включая «failures never throw») зелёные.

Проверка: `pnpm --filter @orders/cache test && pnpm --filter @orders/cache tsc && pnpm --filter @orders/private-api test`.

## Задача 3. Каркас `apps/worker`: пакет, конфиг, тестовая инфраструктура

Файлы: `apps/worker/{package.json, tsconfig.json, vitest.config.ts, .env.example}`, `src/config.ts`;
`test/global-setup.ts` (`prepareTestDatabase` + `prepareTestRedis`, как в private-api), `test/support/{build-test-worker,
outbox-rows, wait-until}.ts`; тест `test/config.test.ts`.

Контракты:
- `package.json`: `@orders/worker`; `dependencies`: `@orders/cache`, `@orders/contracts`, `@orders/database`,
  `@orders/http-kit`, `@orders/logger`, `ioredis`, `zod`; `devDependencies`: `@orders/business-logic` (создание событий в
  тестах), `@types/node`, `typescript`, `vitest`. Скрипты: `start` = `node --env-file-if-exists=.env src/main.ts`,
  `dev` = то же с `--watch`, `test`, `tsc`. `vitest.config.ts` и `tsconfig.json` — как в private-api.
- `.env.example`: `DATABASE_URL=postgresql://orders:orders@localhost:5433/orders`, `REDIS_URL=redis://localhost:6380/0`,
  `LOG_LEVEL=info`, `POLL_INTERVAL_MS=1000`, `BATCH_SIZE=50`, `MAX_ATTEMPTS=5`, `SHUTDOWN_TIMEOUT_MS=10000`
  (комментарии как в private-api; `PORT`/`HOST` нет).
- `src/config.ts`: схема `z.object({ ...processEnvShape(), REDIS_URL: RedisUrl, POLL_INTERVAL_MS, BATCH_SIZE, MAX_ATTEMPTS })`,
  целые — `boundedIntegerSchema` (только цифры):
  | Переменная | Диапазон | По умолчанию |
  |---|---|---|
  | `POLL_INTERVAL_MS` | 10..60000 | 1000 |
  | `BATCH_SIZE` | 1..100 | 50 |
  | `MAX_ATTEMPTS` | 1..100 | 5 |
  `loadConfig(env): WorkerConfig`, `WorkerConfig extends ProcessConfig` + `{ redisUrl, pollIntervalMs, batchSize, maxAttempts }`.
  `WorkerSettings` = `Pick<WorkerConfig, 'pollIntervalMs' | 'batchSize' | 'maxAttempts'>` — то, что получает цикл.
- `test/support/build-test-worker.ts`: `buildTestWorker(overrides?: { redisUrl?; settings?: Partial<WorkerSettings> })` →
  `{ deps: WorkerDeps, settings, prisma, redis, logLines(), rawLines, close() }` — Prisma на `testDatabaseUrl`, Redis на
  `testRedisUrl` (или закрытый порт), логгер `service: 'worker-test'` в `createLogSink()`. Типы `WorkerDeps` появляются
  в задаче 5; в задаче 3 файл содержит только то, что нужно config-тестам (остальное добавляется по мере задач).
- `test/support/outbox-rows.ts`: `readOutbox()` — все строки, отсортированные по `(occurredAt, id)`; `insertRawEvent({ id?,
  type, version?, payload, occurredAt?, attempts? })` через `testPrisma.outboxEvent.create`.
- `test/support/wait-until.ts`: `waitUntil(check: () => Promise<boolean>, { timeoutMs, what })` — опрос каждые 20 мс,
  по дедлайну ошибка с `what`.

Шаги (test-first, `config.test.ts`):
1. Только `DATABASE_URL` + `REDIS_URL` → полный `toEqual` с умолчаниями (1000/50/5/10000, `logLevel: undefined`).
2. `.env.example` целиком принимается `loadConfig` (шов файла, как в private-api); в нём нет `PORT`.
3. Границы (`it.each`): каждое из трёх чисел — min ✓, max ✓, min-1 ✗, max+1 ✗, `''` ✗, `' 5'`, `'1e3'`, `'0x10'`, `'5.0'`, `'-1'` ✗;
   сообщение `Invalid environment variables:\n  BATCH_SIZE: ...` называет ровно ту переменную.
4. Нет `REDIS_URL` → ошибка с `REDIS_URL`; `http://x` ✗; нет `DATABASE_URL` → ошибка с `DATABASE_URL`, значение URL в
   сообщение не попадает. `PORT: 'abc'` не мешает (worker его не читает).

Проверка: `pnpm install && pnpm --filter @orders/worker test && pnpm --filter @orders/worker tsc`.

## Задача 4. SQL outbox: выборка пачки и отметки

Файлы: `src/outbox/{outbox-row, claim-batch, mark-event}.ts`; тест `test/claim-batch.test.ts`.

Контракты (`Tx` = `Prisma.TransactionClient` из `@orders/database`):
- `interface OutboxRow { id: string; type: string; version: number; payload: unknown; occurredAt: Date; attempts: number }`
  — сырая строка, тип/версия ещё не проверены.
- `claimBatch(tx: Tx, limits: { batchSize: number; maxAttempts: number }): Promise<OutboxRow[]>` — один `$queryRaw`:
  ```sql
  SELECT id, type, version, payload, occurred_at, attempts FROM outbox_events
  WHERE processed_at IS NULL AND attempts < $maxAttempts
  ORDER BY occurred_at, id LIMIT $batchSize FOR UPDATE SKIP LOCKED
  ```
  (параметры — только через теги `$queryRaw`, без строковой склейки; маппинг колонок в camelCase в одном месте).
- `markProcessed(tx, id): Promise<void>` — `UPDATE … SET processed_at = clock_timestamp() WHERE id = $id AND processed_at IS NULL`.
- `markFailed(tx, id, lastError: string): Promise<number>` — `UPDATE … SET attempts = attempts + 1, last_error = $lastError
  WHERE id = $id RETURNING attempts` → новое значение `attempts`.

Шаги (test-first; каждый тест открывает `testPrisma.$transaction` сам):
1. Порядок: 4 строки с явными `occurred_at` (t2, t1, t1, t3) и id `…0002`/`…0001` для равных t1 → порядок
   `[t1/0001, t1/0002, t2, t3]` (тай-брейк по id); полное `toEqual` строк (payload как объект, `occurredAt` — `Date`).
2. Фильтры: обработанная (`processed_at` задан) и `attempts = maxAttempts` не выбираются; `attempts = maxAttempts - 1` —
   выбирается; `batchSize: 2` из 4 → первые 2.
3. **SKIP LOCKED (детерминированно):** транзакция A забирает `batchSize: 2` из 4 и **держит** транзакцию (промис-шлюз);
   параллельная транзакция B с `batchSize: 50` получает ровно 2 других строки, не ожидая A (B завершается, пока A открыта);
   после отката A транзакция C снова получает первые 2. Контроль: без `SKIP LOCKED` такого не бывает — не проверяем
   (сам факт неблокировки B при открытой A доказывает пропуск).
4. `markProcessed` → у строки `processed_at` ≠ null, остальные колонки прежние, другие строки не тронуты; повторный
   `markProcessed` не меняет время (условие `processed_at IS NULL`). `markFailed` → вернул 1, `attempts: 1`,
   `last_error` записан, `processed_at` null; второй вызов → 2.
5. Откат: `markFailed` внутри транзакции, которая затем бросает → строка без изменений (`attempts: 0`, `last_error: null`).

Проверка: `pnpm --filter @orders/worker test -- claim-batch && pnpm --filter @orders/worker tsc`.

## Задача 5. Разбор конверта, описание сбоя и обработчики событий

Файлы: `src/events/{decode-event, handle-event, notify-order, invalidate-price}.ts`, `src/failure/describe-failure.ts`,
`src/worker-deps.ts`; тесты `test/decode-event.test.ts`, `test/describe-failure.test.ts`, `test/handle-event.test.ts`.

Контракты:
- `WorkerDeps` = `{ readonly prisma: PrismaClient; readonly redis: Redis; readonly logger: Logger }`.
- `SUPPORTED_EVENT_VERSION = 1`. `decodeEvent(row: OutboxRow): EventEnvelope` — собирает конверт
  `{ id, type, version, occurredAt: row.occurredAt.toISOString(), payload }`, проверяет `EventEnvelope.safeParse`
  (`@orders/contracts`); неуспех → `InvalidEventError('invalid event envelope: <path>: <message>; …')` (пути и
  сообщения Zod, **без** значений); `version !== 1` → `InvalidEventError('unsupported event version <v> for <type>')`.
  Неизвестный `type` (в БД невозможен из-за CHECK) отклоняется той же проверкой схемы.
- `describeFailure(error: unknown): string` — `"<name>: <message>"` (не-`Error` → `NonError: String(value)`), переводы
  строк заменены пробелами, обрезка до `LAST_ERROR_MAX_LENGTH = 500` символов. Без стека, без `command/args`.
- `handleEvent(deps, event: EventEnvelope): Promise<void>` — таблица обработчиков по `type` (lookup, не `if`/`switch`
  по строкам; исчерпывающая по `EventType` через `satisfies Record<EventType, …>`):
  - `product.price_changed` → `invalidateProductOrThrow(deps.redis, payload.productId)`; ошибка пробрасывается.
  - `order.created` → `logger.info({ notification: 'order.created', eventId, orderId, userId, totalMinor, itemCount }, 'notification: order created')`.
  - `order.status_changed` → `logger.info({ notification: 'order.status_changed', eventId, orderId, userId, fromStatus, toStatus }, 'notification: order status changed')`.
  Обработчики не читают БД и не пишут ничего, кроме лога/Redis: повтор события безопасен (at-least-once).

Шаги (test-first):
1. decode (строки — результат настоящих сценариев: `createOrder`, `changeOrderStatus`, `updateProductPrice` на
   `testPrisma`, затем чтение через `claimBatch`): каждый тип декодируется, `EventEnvelope.parse` результата ✓, `occurredAt`
   — ISO-строка, равная `occurred_at` строки.
2. decode отказы (`it.each` через `insertRawEvent`): `version: 2` → точное сообщение `unsupported event version 2 for
   order.created`; payload `{}` для `order.created`; `orderId: "1"`; `toStatus: "CANCELLED"`; `newPriceMinor: 2147483648`;
   payload-массив; payload `null`-JSON → `InvalidEventError` с путём (`payload.orderId` и т.п.); сообщение **не содержит**
   подставленного значения (например, `"secret-value"` в лишнем поле строкового типа). Неизвестный type — unit на
   объекте `OutboxRow` в памяти (не мок: чистая функция).
3. describeFailure: `new Error('boom')` → `'Error: boom'`; `TypeError` → префикс `TypeError`; строка `'x'` → `'NonError: x'`;
   сообщение 2000 символов → длина ровно 500; `'a\nb'` → `'Error: a b'`; ошибка ioredis не протаскивает `args`.
4. handle `product.price_changed`: в Redis 15 заранее записаны ключи товара, списка и другого товара → после обработки
   первые два отсутствуют, третий цел, токен поколения изменился; повторная обработка того же события → резолвится, ничего
   нового не ломает (идемпотентность). Redis недоступен (`buildTestWorker({ redisUrl: closed })`) → `handleEvent`
   отклоняется, исключение — ошибка ioredis.
5. handle уведомления: пользователь создан `registerUser` с email `notify-me@example.com` и именем → строка лога
   (`logLines()`) полностью `toEqual` (кроме `time`/`pid`/`hostname`): `level: 30`, `service`, `msg`, `notification`,
   `eventId`, `orderId`, `userId`, `totalMinor`, `itemCount` (для created) / `fromStatus`, `toStatus` (для changed);
   весь сырой вывод лога не содержит email, имени пользователя, `password`.

Проверка: `pnpm --filter @orders/worker test && pnpm --filter @orders/worker tsc`.

## Задача 6. Обработка пачки и drain

Файлы: `src/outbox/process-batch.ts`, `src/outbox/drain.ts`; тест `test/process-batch.test.ts`.

Контракты:
- `BATCH_TRANSACTION_TIMEOUT_MS = 30_000` (Prisma по умолчанию 5 с: 100 событий × таймаут команды Redis 200 мс = 20 с в худшем случае).
- `processBatch(deps: WorkerDeps, settings: WorkerSettings): Promise<BatchResult>`, `BatchResult = { claimed: number; failed: number }`:
  одна `deps.prisma.$transaction(async (tx) => …, { timeout: BATCH_TRANSACTION_TIMEOUT_MS })`: `claimBatch` → для каждой
  строки **последовательно** `decodeEvent` + `handleEvent` в `try/catch`:
  успех → `markProcessed` + `debug`; сбой → `describeFailure` → `markFailed` → новый `attempts`;
  `attempts < maxAttempts` → `warn('outbox event failed')`, иначе `error('outbox event dead')`. Ошибки БД
  (claim/mark) **не** ловятся здесь — откатывают всю транзакцию и уходят вызывающему.
- `drain(deps, settings): Promise<void>` — `processBatch` повторяется, пока `claimed === batchSize && failed === 0`
  (между пачками нет ожидания).

Шаги (test-first):
1. Успех: заказ (`createOrder`) + смена статуса + смена цены → одна пачка: все три строки `processed_at` задан,
   `attempts: 0`, `last_error: null`; `{ claimed: 3, failed: 0 }`; две уведомительные строки лога и сброшенные ключи.
2. Смешанная пачка: валидное, `version: 2`, валидное (по `occurred_at`) → валидные обработаны, у невалидного
   `attempts: 1`, `last_error: 'InvalidEventError: unsupported event version 2 for order.created'`, `processed_at: null`;
   одна строка `warn` с `eventId`, `attempts: 1`; `{ claimed: 3, failed: 1 }`. Следующий `processBatch` берёт **только**
   его (`claimed: 1`), `attempts: 2` (повтор на следующей пачке).
3. Порог: `maxAttempts: 2` → второй сбой даёт `attempts: 2` и ровно одну строку `error` `outbox event dead` (`eventId`,
   `type`, `attempts: 2`, `lastError`); третий `processBatch` → `claimed: 0`, строка не изменилась, новых строк лога о нём
   нет. Граница: `maxAttempts: 1` → «мёртвое» с первого сбоя.
4. Redis недоступен: `product.price_changed` → `attempts: 1`, `last_error` начинается с имени ошибки ioredis; затем тот же
   worker-набор с рабочим Redis (второй `buildTestWorker` на ту же БД) → событие обработано, ключи товара/списка удалены.
5. Ошибка БД откатывает всё: пачка из 2 валидных событий; временный триггер `BEFORE UPDATE ON outbox_events`
   (создаётся в тесте, удаляется в `finally`) бросает исключение только для `id` **второго** события → `processBatch`
   отклоняется с ошибкой БД; обе строки без изменений (`attempts: 0`, `processed_at: null`) — отметка первого откатилась,
   отметки не частичные. Следующий `processBatch` (триггер снят) обрабатывает оба (повтор первого безвреден).
6. Две параллельные пачки: 6 событий, `batchSize: 3`, `Promise.all([processBatch(w1), processBatch(w2)])` на двух
   разных Prisma-клиентах → все 6 обработаны, каждое `eventId` встречается в уведомлениях ровно один раз (суммарно по обоим
   логам), сумма `claimed` = 6.
7. drain: `batchSize: 2`, 5 валидных событий → один `drain` обрабатывает все 5 (3 пачки: 2, 2, 1). 4 события → тоже все
   (пачки 2, 2, 0). Без hot loop: `batchSize: 2`, 2 невалидных первыми + 3 валидных → после одного `drain` у невалидных
   `attempts: 1` (не `maxAttempts`), валидные не тронуты (будут на следующем тике).

Проверка: `pnpm --filter @orders/worker test -- process-batch && pnpm --filter @orders/worker tsc`.

## Задача 7. Цикл опроса, точка входа и корректная остановка

Файлы: `src/worker-loop.ts`, `src/main.ts`; тесты `test/worker-loop.test.ts`, `test/main.test.ts`.

Контракты:
- `createWorkerLoop(deps, settings): WorkerLoop`, `WorkerLoop = { start(): void; stop(): Promise<void> }`.
  `start` планирует тик через `setTimeout(0)`; тик = `drain` в `try/catch` (ошибка → `error({ error: describeFailure(err) }, 'outbox batch failed')`), затем, если не остановлен, следующий тик через `pollIntervalMs`.
  `stop()`: флаг остановки, `clearTimeout`, ожидание текущего тика (если идёт), идемпотентен; после резолва новых пачек нет.
- `main.ts`: `loadConfigOrExit(() => loadConfig(process.env))` → `createLogger({ service: 'worker', level })` →
  `createPrismaClient(databaseUrl)`, `createRedisClient(redisUrl, logger)` → `createWorkerLoop` →
  `buildShutdownDeps({ close: () => loop.stop(), log: logger }, { redis, prisma }, shutdownTimeoutMs)` →
  `handleShutdownSignals(createShutdownHandler(deps))` → `loop.start()` → `info('worker started', { pollIntervalMs,
  batchSize, maxAttempts })` (строка готовности). Импорты — из `@orders/http-kit/process`. Старт не ждёт ни Postgres, ни Redis.
  Порядок остановки (из `buildShutdownDeps`): дождаться пачки → `redis.disconnect()` → `prisma.$disconnect()` → exit 0;
  таймаут → `forcing exit … shutdown timeout`, exit 1; второй сигнал → exit 1 сразу (семантика http-kit).

Шаги (test-first):
1. loop (`worker-loop.test.ts`, `pollIntervalMs: 50`): событие, вставленное после `start`, обрабатывается (`waitUntil`
   `processed_at` не null); второе событие, вставленное после первого тика, — тоже (цикл продолжается).
2. Устойчивость: worker на Prisma с `DATABASE_URL` на закрытый порт → за ≥ 3 интервала ≥ 2 строки `error`
   `outbox batch failed`, `start` не бросил, `stop()` резолвится; вывод лога не содержит пароля из URL.
3. `stop()` дожидается пачки (детерминированно): тест открывает транзакцию с `LOCK TABLE outbox_events IN ACCESS
   EXCLUSIVE MODE` и держит её; worker начинает тик и блокируется на claim; вызывается `stop()` → его промис не резолвлен,
   пока замок держится (проверка флагом после того, как в `pg_stat_activity` виден ожидающий запрос worker'а); замок
   снят → событие обработано, затем `stop()` резолвится; событие, вставленное после `stop()`, через 3 интервала не обработано.
4. main (`main.test.ts`, `startServiceProcess({ cwd, env, entry: 'src/main.ts' })`, `POLL_INTERVAL_MS=100`, БД
   `testDatabaseUrl`, Redis `testRedisUrl`; ожидание — строка `worker started` в выводе):
   - **сквозной сценарий:** через business-logic на `testPrisma` — `registerUser`, `createProduct`, прогретые ключи товара
     и списка в Redis 15, `createOrder`, `changeOrderStatus` (CREATED→CONFIRMED), `updateProductPrice` → `waitUntil` все
     `processed_at` заданы; в выводе две строки `notification` с нужными `orderId`/`fromStatus`/`toStatus`; ключи товара и
     списка удалены; вывод не содержит email пользователя; SIGTERM → `{ code: 0, signal: null }`, строка `shutting down`
     с `signal: 'SIGTERM'`, `service: 'worker'`.
   - SIGINT → exit 0.
   - нет `DATABASE_URL` → exit 1, вывод называет переменную; `BATCH_SIZE=0` → exit 1 с `BATCH_SIZE`; значения не печатаются.
   - Postgres недоступен при старте (`DATABASE_URL` на закрытый порт): процесс жив, в выводе ≥ 2 `outbox batch failed`,
     нет пароля из URL; SIGTERM → exit 0.
   - Redis недоступен: процесс стартует, `order.created` обработан (уведомления от Redis не зависят), `product.price_changed`
     получает `attempts ≥ 1`; SIGTERM → exit 0.
   - in-flight пачка при SIGTERM (тот же приём с `LOCK TABLE`): SIGTERM → процесс не выходит, пока замок держится; замок
     снят → событие обработано, exit 0.
   - таймаут остановки: `SHUTDOWN_TIMEOUT_MS=300`, замок держится → exit 1, в выводе `shutdown timeout`; после снятия
     замка строка события без изменений (`attempts: 0`, `processed_at: null` — транзакция worker'а откатилась с
     соединением). Второй SIGTERM при удерживаемом замке → exit 1 с `second SIGTERM`.

Проверка: `pnpm --filter @orders/worker test && pnpm --filter @orders/worker tsc && pnpm test` (корень, последовательно).

## Задача 8. Финальное ревью и живой smoke

Файлы: только исправления по итогам; раздел «Изменения при реализации» в этом плане (если были отступления).

Шаги:
1. code-reviewer по всему подпроекту против спецификации §1/§5/§7, этого плана и «Фокуса ревью»; отдельный проход
   по `real-tests` (нет поверхностных тестов, все отказы с проверкой состояния после).
2. Полный прогон: `pnpm test` (корень) и `tsc` всех затронутых пакетов (`http-kit`, `cache`, `public-api`, `private-api`,
   `worker`) — зелёные.
3. Живой smoke на dev-окружении (БД `orders`, Redis БД 0; `docker compose up -d`; в `.env` каждого app — значения из
   `.env.example`): запустить `public-api`, `private-api`, `worker` (`pnpm --filter … start` в фоне, логи в scratchpad).
   - public: регистрация уникального пользователя → логин → `GET /products` (кеш прогрет: `redis-cli -p 6380 -n 0 KEYS 'orders:v1:*'`)
     → `POST /orders` с `Idempotency-Key`;
   - private: `POST /orders/:id/status` CREATED→CONFIRMED, `PATCH /products/:id/price`;
   - worker: в логе два `notification` (без email), в `psql … -c "SELECT type, processed_at, attempts FROM outbox_events
     ORDER BY occurred_at DESC LIMIT 5"` все обработаны; ключи товара/списка в Redis 0 отсутствуют до следующего
     `GET /products`; ответ `GET /products/:id` показывает новую цену.
   - SIGTERM всем трём → exit 0. Данные smoke в dev-БД остаются (уникальные имена), миграции/сброс не выполняются.
4. `graphify update .`; отчёт пользователю: что сделано, отступления, открытые вопросы.

---

## Решения, принятые мной (можно поправить)

1. Worker — `apps/worker` (колокация сервиса); SQL claim/mark — в worker, business-logic не меняется. HTTP-сервера и
   порта нет; `/health` нет — готовность определяется строкой лога `worker started`.
2. Цикл: цепочка `setTimeout` (тики не перекрываются); пачка — одна транзакция `SELECT … FOR UPDATE SKIP LOCKED`
   (`ORDER BY occurred_at, id`, `attempts < MAX_ATTEMPTS`), события по порядку, отметки в той же транзакции.
   Умолчания `POLL_INTERVAL_MS` 1000, `BATCH_SIZE` 50, `MAX_ATTEMPTS` 5. Колонки бэкоффа нет (YAGNI).
3. **Drain только при полной пачке без сбоев.** Иначе сбойные события перечитывались бы мгновенно и сжигали все попытки
   за миллисекунды; так повтор — не чаще раза за интервал.
4. Конверт проверяется `EventEnvelope` из contracts; contracts принимает любую `version ≥ 1`, поэтому worker
   дополнительно требует `version === 1` (`SUPPORTED_EVENT_VERSION`). Любая ошибка разбора — сбой события, не цикла.
5. Для «инвалидация не удалась → повтор» в `@orders/cache` добавлена **бросающая** `invalidateOrThrow` (+
   `invalidateProductOrThrow`); fail-soft `invalidate` стала обёрткой над ней. Выбрана вместо `invalidate → boolean`:
   причина сбоя нужна для `last_error`, а булево её теряет; существующие вызовы не меняются.
6. Конфиг: в http-kit выделен `processEnvShape()` (`DATABASE_URL`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS`); `baseEnvShape`
   = он + `PORT`/`HOST`. Worker не знает о `PORT`/`HOST` и не валидирует их. Границы: интервал 10..60000 мс, пачка
   1..100, попытки 1..100.
7. Новая точка входа `@orders/http-kit/process` без рантайм-импорта Fastify: worker переиспользует конфиг и остановку,
   не загружая HTTP-фреймворк. `startServiceProcess` получил необязательный `entry` (worker стартует `src/main.ts`, а не
   `src/server.ts` — это не сервер).
8. Остановка — существующий `createShutdownHandler`/`buildShutdownDeps`: `closeApp` = `loop.stop()` (дождаться пачки),
   затем `redis.disconnect()`, затем `prisma.$disconnect()`. Таймаут → exit 1, а незавершённая транзакция пачки
   откатывается вместе с соединением: события остаются необработанными и будут взяты снова (at-least-once).
9. Старт не ждёт Postgres/Redis: недоступный Postgres даёт `error` на каждом тике, процесс живёт (решение «цикл не
   падает»; так же APIs не ждут Redis). Недоступный Redis не мешает уведомлениям.
10. `processed_at = clock_timestamp()` (как `occurred_at` после миграции №3), а не `now()` времени начала транзакции.
11. Таймаут транзакции пачки 30 с (вместо 5 с Prisma по умолчанию): худший случай — `BATCH_SIZE` 100 × 200 мс таймаута Redis = 20 с.
12. `last_error` = `"<name>: <message>"`, одна строка, ≤ 500 символов; ошибки Zod описываются путями и сообщениями без
    значений; ошибки ioredis — без `command/args`.
13. Уведомление `order.created` логирует `itemCount` и `totalMinor`, но не позиции и не данные пользователя; email
    worker не читает вовсе (нет запроса к `users`) — PII в лог попасть неоткуда.
14. Порог: строка `error` `outbox event dead` пишется ровно в том сбое, который довёл `attempts` до `MAX_ATTEMPTS`;
    дальше событие не выбирается и не логируется. Уменьшение `MAX_ATTEMPTS` делает часть событий «мёртвыми» молча.

## Не входит

- Колонка/расчёт бэкоффа, «оживление» мёртвых событий (CLI/эндпоинт), очистка/архивация обработанных строк.
- Настоящая отправка уведомлений (email/push), шаблоны, данные пользователя в уведомлении.
- Метрики/health-эндпоинт worker'а, несколько типов воркеров, партиционирование по ключу, строгий порядок между
  параллельными worker'ами.
- Изменения contracts, business-logic, схемы БД (если ревью найдёт несовместимость — стоп и вопрос пользователю).

### Принятые ограничения

- At-least-once: падение между обработчиком и коммитом → событие обработается снова (повторный лог-уведомление,
  повторный сброс кеша — безвредно).
- Без бэкоффа: при Redis, недоступном дольше ~`MAX_ATTEMPTS × POLL_INTERVAL_MS` (≈ 5 с), события `product.price_changed`
  становятся «мёртвыми». Устаревание каталога всё равно ограничено TTL 60 с, а private-api сбрасывает кеш сам сразу
  после коммита; первый тик сразу после старта может потратить попытку, пока клиент Redis ещё не `ready`.
- Мёртвые события остаются в частичном индексе `processed_at IS NULL` и просматриваются каждым claim (фильтр
  `attempts < MAX_ATTEMPTS` применяется после индекса); при их накоплении нужна ручная чистка.
- Порядок гарантируется только внутри пачки одного worker'а; при нескольких worker'ах и повторах событие может быть
  обработано позже следующего за ним (для инвалидации и логов это безразлично).
- Транзакция пачки держит строки заблокированными на время вызовов Redis (до ~20 с в худшем случае).
- Сбойное событие в голове очереди задерживает остальную полную пачку до следующего тика (из-за правила drain).

## Изменения при реализации

- `BATCH_SIZE` ограничен диапазоном 1..100 (в плане было 1..1000): 100 × 200 мс таймаута Redis = 20 с должно укладываться
  в таймаут транзакции пачки 30 с.
- Лог-строки outbox (`outbox event failed`, `outbox event dead`, `outbox event processed`) пишутся только после коммита
  транзакции: откатанная пачка повторяется и не должна логировать дважды. Логи самих обработчиков (уведомления) не
  буферизуются и при откате могут повториться (at-least-once).
- `drain` останавливается по `AbortSignal` (shutdown не ждёт, пока выберется очередь).
- `describeFailure` имеет запасные варианты: обрезка по границе суррогатной пары, безопасный вывод не-`Error` значений
  (`null`-прототип, бросающий `toString`) и геттеров `name`/`message`.
- Обработчики событий живут прямо в `handle-event.ts`, отдельных файлов на обработчик нет.
- `start()` цикла идемпотентен: повторный вызов и вызов после `stop()` ничего не делают.
- Принятое ограничение: `InvalidEventError` (нераспознаваемое событие) тоже расходует все `MAX_ATTEMPTS` попыток и пишет
  по предупреждению на каждую, прежде чем стать «мёртвым».
