-- Optional Idempotency-Key of private-api POST /products. Both columns stay NULL for a product created without the
-- header (back-office clients that do not send it keep the old behaviour) and for every existing row, so adding them
-- rewrites nothing. A key is unique across all products: private-api has one caller identity (the API key), so there
-- is no user to scope it by, unlike UNIQUE(user_id, idempotency_key) on orders. NULLs never collide in a UNIQUE index.
-- Zero-downtime, as in the earlier migrations: give up instead of queueing every later writer behind our ACCESS
-- EXCLUSIVE request. The new columns are NULL in every existing row, so the CHECK validates without a rewrite, and the
-- catalog is small enough for a plain (non-CONCURRENTLY) unique index.
SET lock_timeout = '5s';

ALTER TABLE "products" ADD COLUMN "idempotency_key" TEXT,
ADD COLUMN "request_hash" TEXT;

CREATE UNIQUE INDEX "products_idempotency_key_key" ON "products"("idempotency_key");

-- Hand-written (Prisma has no CHECK): a key always comes with the hash of its request, and a hash never without a key.
ALTER TABLE "products" ADD CONSTRAINT "products_idempotency_key_request_hash_check"
  CHECK (("idempotency_key" IS NULL) = ("request_hash" IS NULL));
