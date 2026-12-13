-- Optional Idempotency-Key of private-api POST /products. Both columns stay NULL for a product created without the
-- header (back-office clients that do not send it keep the old behaviour) and for every existing row, so adding them
-- rewrites nothing. A key is unique across all products: private-api has one caller identity (the API key), so there
-- is no user to scope it by, unlike UNIQUE(user_id, idempotency_key) on orders. NULLs never collide in a UNIQUE index.
-- Zero-downtime, in three migrations:
--   1. this one: the columns and the CHECK added NOT VALID, each a short ACCESS EXCLUSIVE catalog change; lock_timeout
--      makes it give up instead of queueing every later writer behind its lock request (as in F10, 20261212200000);
--   2. 20261213140100: VALIDATE CONSTRAINT, which scans the rows under SHARE UPDATE EXCLUSIVE (reads and writes go on);
--   3. 20261213140200: the unique index built CONCURRENTLY (writers go on while it is built).
-- Measured with Prisma 7.10 (`prisma migrate deploy` into a scratch schema): a migration file is NOT run as one
-- transaction; each statement commits on its own and a failure leaves the earlier ones applied. The split keeps each
-- step a migration of its own that can fail, be fixed and be deployed again on its own.
SET lock_timeout = '5s';

ALTER TABLE "products" ADD COLUMN "idempotency_key" TEXT,
ADD COLUMN "request_hash" TEXT;

-- Hand-written (Prisma has no CHECK): a key always comes with the hash of its request, and a hash never without a key.
ALTER TABLE "products" ADD CONSTRAINT "products_idempotency_key_request_hash_check"
  CHECK (("idempotency_key" IS NULL) = ("request_hash" IS NULL)) NOT VALID;
