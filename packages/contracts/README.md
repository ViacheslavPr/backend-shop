# @orders/contracts

Zod 4 schemas and inferred types shared by all apps: auth, products, orders, pagination,
`ProblemDetails` (RFC 9457), event payloads and the event envelope. The only runtime dependency is `zod`.

Each schema is exported together with `type X = z.infer<typeof X>`. `OrderStatus` and `EVENT_TYPES`
are checked against the database enum and the `outbox_events_type_check` constraint by the seam tests.

`IdParam` is the route-params object `{ id }`: the URL string is coerced to an integer in `1..2147483647`
(int4). For a param with another name, reuse `IdParam.shape.id`.

## Tests

Requires the Postgres from the root `compose.yaml` (database `orders_test`).

```sh
pnpm --filter @orders/contracts test
pnpm --filter @orders/contracts exec tsc --noEmit
```
