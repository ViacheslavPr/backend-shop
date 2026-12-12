-- Hand-written: validates the outbox_events_type_check added NOT VALID by 20261212200000. A separate
-- migration because each migration file is applied as one transaction: here VALIDATE scans the existing
-- rows under SHARE UPDATE EXCLUSIVE only, so the worker and the APIs keep reading and writing, whereas in
-- the previous file it would scan while still holding the ACCESS EXCLUSIVE lock taken by ADD CONSTRAINT.
ALTER TABLE "outbox_events" VALIDATE CONSTRAINT "outbox_events_type_check";
