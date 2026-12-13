-- Hand-written: validates products_idempotency_key_request_hash_check, added NOT VALID by 20261213140000. VALIDATE scans
-- the existing rows under SHARE UPDATE EXCLUSIVE only, so the APIs and the worker keep reading and writing products.
SET lock_timeout = '5s';

ALTER TABLE "products" VALIDATE CONSTRAINT "products_idempotency_key_request_hash_check";
