# @orders/logger

Shared Pino logger factory for Orders Lab services.

```ts
import { createLogger } from '@orders/logger';

const logger = createLogger({ service: 'public-api' });
logger.info({ orderId }, 'order created');
```

## Options

- `service` - written to every line as `service`.
- `level` - `fatal | error | warn | info | debug | trace | silent`. Falls back to `LOG_LEVEL`, then `info`; an empty `LOG_LEVEL=''` counts as unset (whitespace-only does not). An unknown `LOG_LEVEL` throws `Invalid LOG_LEVEL: <value>` (case sensitive). `LOG_LEVEL` is not read when `level` is given.
- `destination` - Pino destination stream, defaults to stdout. Meant for tests.

## Output

One JSON line: `level` (Pino number), ISO `time`, `service`, `msg` and merged fields. No `pid`/`hostname`.

## Redaction

Replaced with `[Redacted]`: `req.headers.authorization`, `req.headers["x-api-key"]`, `password`, `token`, `refreshToken` and `accessToken` at top level and one level deep (`*.password`, `*.token`, `*.refreshToken`, `*.accessToken`). A `*.x` path matches exactly one level: `body.token` is redacted, `body.user.token` is not.

`pino-pretty` is not a dependency; add it to a service's devDependencies if needed.
