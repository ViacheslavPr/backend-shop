-- Optional Idempotency-Key of private-api POST /products. Both columns stay NULL for a product created without the
-- header (back-office clients that do not send it keep the old behaviour) and for every existing row, so adding them
-- rewrites nothing. A key is unique across all products: private-api has one caller identity (the API key), so there
-- is no user to scope it by, unlike UNIQUE(user_id, idempotency_key) on orders. NULLs never collide in a UNIQUE index.
-- Zero-downtime, in three migrations:
--   1. this one: the columns and the CHECK added NOT VALID, a short ACCESS EXCLUSIVE catalog change; lock_timeout
--      makes it give up instead of queueing every later writer behind its lock request (as in F10, 20261212200000);
--   2. 20261213140100: VALIDATE CONSTRAINT, which scans the rows under SHARE UPDATE EXCLUSIVE (reads and writes go on);
--   3. 20261213140200: the unique index built CONCURRENTLY (reads and writes go on while it is built).
-- Prisma 7.10 commits each statement of a migration file on its own (measured with `prisma migrate deploy`), so the
-- columns and the CHECK are ONE statement: it applies whole or not at all. After a lock_timeout nothing is left half
-- done, and `prisma migrate resolve --rolled-back 20261213140000_product_idempotency_key` then a redeploy is safe.
SET lock_timeout = '5s';

-- Hand-written CHECK (Prisma has no CHECK): a key always comes with the hash of its request, and a hash never without a
-- key.
ALTER TABLE "products"
  ADD COLUMN "idempotency_key" TEXT,
  ADD COLUMN "request_hash" TEXT,
  ADD CONSTRAINT "products_idempotency_key_request_hash_check" CHECK (("idempotency_key" IS NULL) = ("request_hash" IS NULL)) NOT VALID;
