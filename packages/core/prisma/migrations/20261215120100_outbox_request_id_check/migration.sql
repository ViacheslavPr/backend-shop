-- Hand-written CHECK (Prisma has no CHECK): request_id is NULL or a non-empty string. EventEnvelope's requestId is a
-- non-empty string, so a row with '' could never be published. Added NOT VALID: a short ACCESS EXCLUSIVE catalog
-- change with no scan under the lock, given up after lock_timeout rather than queueing every later writer (as in F10,
-- 20261212200000). One statement, so after a lock_timeout nothing is half done:
-- `prisma migrate resolve --rolled-back 20261215120100_outbox_request_id_check`, then deploy again.
-- 20261215120200 validates it.
SET lock_timeout = '5s';

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_request_id_check" CHECK ("request_id" <> '') NOT VALID;
