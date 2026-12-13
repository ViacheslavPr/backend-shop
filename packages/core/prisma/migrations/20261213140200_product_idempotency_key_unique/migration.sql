-- UNIQUE(idempotency_key) of products (schema.prisma `@unique`), built CONCURRENTLY: writers keep inserting and
-- updating products while the index is built. CREATE INDEX CONCURRENTLY cannot run inside a transaction block; Prisma
-- 7.10 runs each statement of a migration file on its own (measured: `prisma migrate deploy` applies this file).
-- No lock_timeout: the build waits for transactions that are already open without blocking anyone, and giving up
-- would leave an INVALID index behind. RESET drops a lock_timeout an earlier migration may have left on the session.
-- A build that fails all the same leaves an INVALID index of this name: drop it, then
-- `prisma migrate resolve --rolled-back 20261213140200_product_idempotency_key_unique` and deploy again.
RESET lock_timeout;

CREATE UNIQUE INDEX CONCURRENTLY "products_idempotency_key_key" ON "products"("idempotency_key");
