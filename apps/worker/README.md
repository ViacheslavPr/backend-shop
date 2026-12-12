# @orders/worker

Фоновый процесс: читает таблицу `outbox_events` и обрабатывает события. Как это устроено по шагам: [docs/how-it-works.md](docs/how-it-works.md).

- `order.created` — пишет лог-уведомление о заказе.
- `order.status_changed` — пишет лог-уведомление о смене статуса.
- `product.price_changed` — сбрасывает кеш товара и списка товаров в Redis.
- `product.created` — сбрасывает кеш списка товаров в Redis (страховка, если private-api не достучался до Redis после `POST /products`).

События берутся пачками (`FOR UPDATE SKIP LOCKED`), поэтому можно запускать несколько worker'ов. Доставка at-least-once:
после сбоя событие обработается повторно. Неудачная попытка увеличивает `attempts` и пишет `last_error`; когда
`attempts >= MAX_ATTEMPTS`, событие считается мёртвым и больше не берётся.

## Переменные окружения

См. `.env.example`.

| Переменная | Диапазон | По умолчанию | Назначение |
|---|---|---|---|
| `DATABASE_URL` | — | обязательна | БД заказов |
| `REDIS_URL` | — | обязательна | Redis с кешем каталога |
| `POLL_INTERVAL_MS` | 10..60000 | 1000 | пауза между тиками; после упавших подряд тиков растёт вдвое до 30 с (не меньше самой паузы), после успешного сбрасывается |
| `BATCH_SIZE` | 1..100 | 50 | событий за транзакцию |
| `MAX_ATTEMPTS` | 1..100 | 5 | попыток до «мёртвого» события |
| `SHUTDOWN_TIMEOUT_MS` | 1..600000 | 35000 | ожидание остановки по SIGTERM |
| `LOG_LEVEL` | — | `info` | уровень логов |

`SHUTDOWN_TIMEOUT_MS` по умолчанию 35 с — дольше 30-секундной транзакции батча, чтобы при остановке батч успел
завершиться. Grace period контейнера (время между SIGTERM и SIGKILL) должен быть не меньше 35 с: по умолчанию
у Docker он 10 с (`docker stop -t` / `stop_grace_period`), у Kubernetes 30 с (`terminationGracePeriodSeconds`).
Иначе SIGKILL оборвёт батч раньше таймаута.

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
UPDATE outbox_events SET attempts = 0, last_error = NULL WHERE id = '<id>';
```

- Увеличение `MAX_ATTEMPTS` «оживляет» мёртвые события: они снова попадают под условие `attempts < MAX_ATTEMPTS`.
- Мёртвые строки остаются в частичном индексе `processed_at IS NULL` и просматриваются каждым claim; при накоплении их
  нужно чистить вручную.
