-- Hand-written: 20261212190000_order_item_quantity_max first shipped without NOT VALID and was edited after it
-- reached main. A database that applied the first version holds a validated constraint; this migration brings
-- every database to the same state: the CHECK is NOT VALID, so new or changed rows are checked and lines stored
-- before the limit stay (pinned by prisma/order-item-quantity-max-migration.test.ts). Idempotent: on a database
-- that applied the edited version it drops and re-adds the same NOT VALID constraint.
-- Zero-downtime: give up instead of queueing behind long transactions; NOT VALID adds the CHECK without a scan.
SET lock_timeout = '5s';

ALTER TABLE "order_items" DROP CONSTRAINT IF EXISTS "order_items_quantity_max_check";

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_max_check" CHECK ("quantity" <= 10000) NOT VALID;
