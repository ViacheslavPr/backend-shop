-- Hand-written: createProduct now records product.created in the outbox, so the worker can drop the
-- cached product list even when the request's own invalidation missed Redis. The allowed types equal
-- EVENT_TYPES in @orders/contracts (pinned by src/seams/contracts).
-- Zero-downtime: give up instead of queueing behind long transactions (every later writer would queue
-- behind our ACCESS EXCLUSIVE request), and add the CHECK NOT VALID so it holds the lock only for the
-- catalog change, without scanning outbox_events. New rows are checked from now on; existing rows are
-- validated in the next migration under a weaker lock.
SET lock_timeout = '5s';

ALTER TABLE "outbox_events" DROP CONSTRAINT "outbox_events_type_check";

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_type_check"
    CHECK ("type" IN ('order.created', 'order.status_changed', 'product.price_changed', 'product.created')) NOT VALID;
