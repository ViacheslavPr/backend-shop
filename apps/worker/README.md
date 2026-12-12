# @orders/worker

Фоновый процесс: читает таблицу `outbox_events` и обрабатывает события. Как это устроено по шагам: [docs/how-it-works.md](docs/how-it-works.md).

- `order.created` — пишет лог-уведомление о заказе.
- `order.status_changed` — пишет лог-уведомление о смене статуса.
- `product.price_changed` — сбрасывает кеш товара и списка товаров в Redis.
- `product.created` — сбрасывает кеш списка товаров в Redis (страховка, если private-api не достучался до Redis после `POST /products`).

События берутся пачками (`FOR UPDATE SKIP LOCKED`), поэтому можно запускать несколько worker'ов. Доставка at-least-once:
после сбоя событие обработается повторно. Неудачная попытка увеличивает `attempts`, пишет `last_error` и откладывает
следующую попытку (`next_attempt_at`): пауза 2 с, затем 4, 8, … 512 с, потолок 600 с. Когда `attempts >= MAX_ATTEMPTS`,
событие считается мёртвым и больше не берётся. С настройками по умолчанию (10 попыток) событие живёт около 17 минут
сбоев (2 + 4 + … + 512 = 1022 с), поэтому короткий простой Redis его не убивает.

Обработанные события старше `OUTBOX_RETENTION_HOURS` worker удаляет сам: раз в `OUTBOX_CLEANUP_INTERVAL_MS`, пачками
по 1000 строк (`FOR UPDATE SKIP LOCKED`). Первый запуск — через один интервал после старта. Необработанные события
(ожидающие и мёртвые) не удаляются никогда.

Порядок деплоя: сначала миграция `20261212210000_outbox_retry_and_cleanup`, потом worker и API. Новый код читает
`next_attempt_at`, а Prisma `create` в API возвращает его в `RETURNING`; до миграции колонки нет, и запросы падают с P2022.
Для `product.created` (F10): сначала миграции `20261212200000_product_created_event` и
`20261212200500_product_created_event_validate`, потом worker, потом private-api; иначе старый worker пометит новые
события как неудачные (`InvalidEventError`), пока они не умрут. Откат — в обратном порядке.

## Переменные окружения

См. `.env.example`.

| Переменная | Диапазон | По умолчанию | Назначение |
|---|---|---|---|
| `DATABASE_URL` | — | обязательна | БД заказов |
| `REDIS_URL` | — | обязательна | Redis с кешем каталога |
| `POLL_INTERVAL_MS` | 10..60000 | 1000 | пауза между тиками; после упавших подряд тиков растёт вдвое до 30 с (не меньше самой паузы), после успешного сбрасывается |
| `BATCH_SIZE` | 1..100 | 50 | событий за транзакцию |
| `MAX_ATTEMPTS` | 1..100 | 10 | попыток до «мёртвого» события |
| `SHUTDOWN_TIMEOUT_MS` | 1..600000 | 35000 | ожидание остановки по SIGTERM |
| `OUTBOX_RETENTION_HOURS` | 1..8760 | 168 | сколько часов хранить обработанные события |
| `OUTBOX_CLEANUP_INTERVAL_MS` | 60000..86400000 | 3600000 | пауза между запусками очистки |
| `LOG_LEVEL` | — | `info` | уровень логов |

`SHUTDOWN_TIMEOUT_MS` по умолчанию 35 с — дольше 30-секундной транзакции батча, чтобы при остановке батч успел
завершиться. Grace period контейнера (время между SIGTERM и SIGKILL) должен быть не меньше 35 с: по умолчанию
у Docker он 10 с (`docker stop -t` / `stop_grace_period`), у Kubernetes 30 с (`terminationGracePeriodSeconds`).
Иначе SIGKILL оборвёт батч раньше таймаута. Идущую очистку остановка прерывает между пачками и дожидается текущего
DELETE.

## Запуск

```sh
pnpm --filter @orders/worker start   # node --env-file-if-exists=.env src/main.ts
pnpm --filter @orders/worker dev     # то же с --watch
pnpm --filter @orders/worker test
pnpm --filter @orders/worker tsc
```

## Мёртвые события

Событие мертво, если оно не обработано и исчерпало попытки. Найти:

```sql
SELECT id, type, attempts, last_error
FROM outbox_events
WHERE processed_at IS NULL AND attempts >= <MAX_ATTEMPTS>;
```

Повторить после устранения причины:

```sql
UPDATE outbox_events SET attempts = 0, last_error = NULL, next_attempt_at = now() WHERE id = '<id>';
```

`next_attempt_at = now()` снимает паузу: без него событие ждало бы до 10 минут после последней неудачи.

- Увеличение `MAX_ATTEMPTS` «оживляет» мёртвые события: они снова попадают под условие `attempts < MAX_ATTEMPTS`.
- Уменьшение `MAX_ATTEMPTS` молча «хоронит» события с `attempts >= MAX_ATTEMPTS`, без строки `outbox event dead`.
- Мёртвые строки остаются в частичном индексе `processed_at IS NULL` и просматриваются каждым claim. Автоматическая
  очистка их не трогает; при накоплении их нужно разбирать вручную.
