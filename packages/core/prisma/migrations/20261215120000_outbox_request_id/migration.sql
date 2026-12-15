-- Hand-written. outbox_events.request_id: the x-request-id of the HTTP request that wrote the event, so the worker can
-- log its handling under the same id. NULL for events written outside a request (seed, scripts) and for every row
-- written before this migration. Nullable with no default, so adding it is a catalog change only: no table rewrite
-- and no scan. It still takes ACCESS EXCLUSIVE on outbox_events for a moment; lock_timeout makes it give up instead of
-- queueing every later writer behind its lock request (as in F10, 20261212200000). One statement, so after a
-- lock_timeout nothing is left half done: `prisma migrate resolve --rolled-back 20261215120000_outbox_request_id`,
-- then deploy again.
SET lock_timeout = '5s';

ALTER TABLE "outbox_events" ADD COLUMN "request_id" TEXT;
