# @orders/contracts

Zod 4 schemas and inferred types shared by all apps: auth, catalog (products), orders, pagination, `ProblemDetails` (RFC
9457), `ReadinessResponse`, event payloads and the event envelope. The only runtime dependency is `zod`.

It is also the one source of the API limits: `INT4_MAX`, `MAX_ORDER_ITEMS`, `MAX_ORDER_QUANTITY`, `DEFAULT_PAGE_LIMIT`,
`MAX_PAGE_LIMIT`, `MAX_CURSOR_LENGTH`, `MAX_IDEMPOTENCY_KEY_LENGTH`, `MAX_EMAIL_LENGTH`, `MAX_USER_NAME_LENGTH`,
`MIN_NEW_PASSWORD_LENGTH`, `MIN_LOGIN_PASSWORD_LENGTH`, `MAX_PASSWORD_LENGTH`, `MAX_PRODUCT_NAME_LENGTH`, the problem
status range `MIN_ERROR_STATUS`..`MAX_ERROR_STATUS`, and `EVENT_VERSION`. Core, the apps and the tests import them
instead of repeating the value.

Each schema is exported together with `type X = z.infer<typeof X>`. `OrderStatus` and `EVENT_TYPES`
are checked against the database enum and the `outbox_events_type_check` constraint by the seam tests.

`IdParam` is the route-params object `{ id }`: the URL string is coerced to an integer in `1..2147483647`
(int4). For a param with another name, reuse `IdParam.shape.id`.

## Tests

No database or Redis needed: the contracts tests are pure schema tests.

```sh
pnpm --filter @orders/contracts test
pnpm --filter @orders/contracts exec tsc --noEmit
```
