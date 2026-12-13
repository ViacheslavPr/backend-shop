-- UNIQUE(idempotency_key) of products (schema.prisma `@unique`), built CONCURRENTLY: reads and writes of products go on
-- while the index is built. The build still holds SHARE UPDATE EXCLUSIVE on products until it ends, so VACUUM (autovacuum
-- included), ANALYZE and any DDL on products wait for it. CREATE INDEX CONCURRENTLY cannot run inside a transaction
-- block; Prisma 7.10 runs each statement of a migration file on its own (measured: `prisma migrate deploy` applies it).
-- No lock_timeout: the build first waits for the transactions already open on products, and giving up there would
-- leave an INVALID index behind. RESET drops a lock_timeout an earlier migration may have left on the session.
-- A build that fails all the same leaves an INVALID index of this name. Recover with
-- `DROP INDEX CONCURRENTLY "products_idempotency_key_key";` (a plain DROP INDEX takes ACCESS EXCLUSIVE and blocks every
-- reader and writer), then `prisma migrate resolve --rolled-back 20261213140200_product_idempotency_key_unique` and
-- deploy again.
RESET lock_timeout;

CREATE UNIQUE INDEX CONCURRENTLY "products_idempotency_key_key" ON "products"("idempotency_key");
