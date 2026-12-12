-- Hand-written (F11, F13).

-- F11: when a failed event may be claimed again. The column is added with now() first: a stable default fills
-- existing rows without rewriting the table (every pending event becomes due at once); clock_timestamp(), the
-- default of every other timestamp written by the database, is volatile and would force a rewrite, so it is set
-- afterwards for new rows only.
ALTER TABLE "outbox_events" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now();
ALTER TABLE "outbox_events" ALTER COLUMN "next_attempt_at" SET DEFAULT clock_timestamp();

-- outbox_events_unprocessed_idx (occurred_at, id) WHERE processed_at IS NULL stays as it is: the claim still orders
-- by (occurred_at, id) and the index serves that order. Pending rows are few (a row leaves the index once
-- processed), so filtering next_attempt_at on the heap rows the claim must lock anyway costs little; a column added
-- after (occurred_at, id) would not narrow the scan.

-- F13: the cleanup finds processed rows past retention by processed_at; unprocessed rows (pending and dead) are
-- never deleted, so they stay out of this index.
CREATE INDEX "outbox_events_processed_at_idx" ON "outbox_events"("processed_at") WHERE "processed_at" IS NOT NULL;
