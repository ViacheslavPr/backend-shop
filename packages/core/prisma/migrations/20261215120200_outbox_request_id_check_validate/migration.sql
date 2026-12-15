-- Hand-written. Validates outbox_events_request_id_check (added NOT VALID in 20261215120100). VALIDATE CONSTRAINT scans
-- the rows under SHARE UPDATE EXCLUSIVE: reads and writes go on meanwhile. Every row that existed before has
-- request_id NULL, which the CHECK accepts.
ALTER TABLE "outbox_events" VALIDATE CONSTRAINT "outbox_events_request_id_check";
