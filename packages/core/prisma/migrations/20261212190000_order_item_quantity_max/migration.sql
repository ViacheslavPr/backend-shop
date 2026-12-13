-- Hand-written: business logic merges lines of one product into one row, so the per-line request
-- bound must also hold for the stored quantity. Equals MAX_ORDER_QUANTITY in @orders/contracts
-- (pinned by src/seams/contracts). order_items_quantity_check (quantity > 0) stays.
-- NOT VALID: every new or changed row is checked, rows written before the limit existed are not, so the
-- migration never fails on an existing database and old orders stay readable (pinned by
-- prisma/order-item-quantity-max-migration.test.ts). It is never validated on purpose: order lines are
-- frozen history and the application never updates them. An UPDATE that reaches a legacy line above the limit
-- still fails, including one cascaded by ON UPDATE CASCADE from a changed orders.id or products.id.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_max_check" CHECK ("quantity" <= 10000) NOT VALID;
